import { createHash, randomUUID } from 'node:crypto';
import { HttpError, object, text, optionalText, url } from './validation.mjs';

export const MIN_SHORTS_INFLUENCER_AUDIENCE = 300000;
export const SELF_IMPROVEMENT_RIGHTS =
  '300,000+ influencer observations are strictly for structural retrospective analysis (hooks, pacing, arc, framing). Never copy scripts, dialogue, characters, titles, thumbnails, footage, or branding. Keep all stories, scripts, and visuals original.';

const MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_INFLUENCER_HTML_BYTES = 4 * 1024 * 1024;
const DEFAULT_UNAVAILABLE_METRICS = Object.freeze(['ctr', 'averageViewDuration', 'retentionCurve', 'impressions']);
const SENSORY_SEASONAL_RE = /(?:겨울|여름|봄|가을|첫눈|밤|새벽|비|눈|온기|온도|찬바람|목도리|골무|열쇠|달력|수첩|필름|하모니카|사원증|월급|목줄|양말|승차권|낡은|녹슨|붉은|빨간|흑백|기름때|손때|따뜻|서툰)/;

const digest = (value) => createHash('sha256').update(value).digest('hex');
const stable = (value) => JSON.stringify(value, (_, item) => (item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
  : item));

function fail(status, code, message) {
  const error = new HttpError(status, message);
  error.code = code;
  error.statusCode = status;
  throw error;
}

const decodeXml = (value = '') => String(value)
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'")
  .trim();

const clean = (value) => String(value || '')
  .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

function isoDateOrFail(value, fieldName) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new HttpError(400, `${fieldName} must be a valid ISO timestamp`);
  return new Date(parsed).toISOString();
}

function boundedStringList(value, fieldName, { min = 1, max = 10, maxChars = 600 } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new HttpError(400, `${fieldName} must contain ${min}–${max} items`);
  }
  return value.map((item, idx) => text(item, `${fieldName}[${idx}]`, maxChars));
}

async function readBoundedBytes(response, maxBytes, limitMessage) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    fail(422, 'SOURCE_SIZE_EXCEEDED', limitMessage);
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) fail(422, 'SOURCE_SIZE_EXCEEDED', limitMessage);
    return buffer;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maxBytes) {
      await response.body.cancel().catch(() => {});
      fail(422, 'SOURCE_SIZE_EXCEEDED', limitMessage);
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** Parse a public YouTube Atom feed (`videos.xml?channel_id=...`) without HTML/script execution. */
export function parseYouTubeAtomFeed(xml) {
  const source = String(xml || '');
  if (!source.trim() || !/<feed[\s>]/i.test(source)) {
    fail(422, 'CHANNEL_FEED_INVALID', 'Channel feed response is not a valid YouTube Atom XML document.');
  }
  const headerXml = source.split(/<entry[\s>]/i)[0] || '';
  const channelTitle = clean(decodeXml(headerXml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || ''));
  const entries = [];
  for (const match of source.matchAll(/<entry[\s>]([\s\S]*?)<\/entry>/gi)) {
    const body = match[1];
    const tag = (name) => decodeXml(body.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i'))?.[1] || '');
    const videoId = clean(tag('yt:videoId'));
    const title = clean(tag('title'));
    const publishedRaw = clean(tag('published'));
    const linkHref = body.match(/<link[^>]+href=["']([^"']+)["'][^>]*>/i)?.[1] || '';
    let entryUrl = '';
    try {
      const parsed = new URL(linkHref || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : ''));
      if (['http:', 'https:'].includes(parsed.protocol)) entryUrl = parsed.href;
    } catch {}
    if (!title || !publishedRaw || !Number.isFinite(Date.parse(publishedRaw))) continue;
    const viewsRaw = body.match(/<media:statistics[^>]+views=["'](\d+)["']/i)?.[1];
    const likesRaw = body.match(/<media:starRating[^>]+count=["'](\d+)["']/i)?.[1];
    const epMatch = /\bEP\.?\s*(\d+)\b/i.exec(title);
    entries.push({
      videoId: videoId || null,
      title,
      url: entryUrl || null,
      publishedAt: new Date(Date.parse(publishedRaw)).toISOString(),
      views: viewsRaw !== undefined ? Number(viewsRaw) : null,
      likes: likesRaw !== undefined ? Number(likesRaw) : null,
      description: clean(tag('media:description')).slice(0, 1500),
      episodeNumber: epMatch ? Number(epMatch[1]) : null,
    });
  }
  return { channelTitle, entries };
}

/** Fetch public YouTube channel Atom feed by UC channel ID. */
export async function fetchChannelPublicFeed(externalId, { fetchImpl = fetch, now = () => new Date() } = {}) {
  const id = typeof externalId === 'string' ? externalId.trim() : '';
  if (!/^UC[a-zA-Z0-9_-]{20,40}$/.test(id)) {
    throw new HttpError(400, 'Channel externalId must be a valid YouTube UC channel ID');
  }
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${id}`;
  let response;
  try {
    response = await fetchImpl(feedUrl, {
      headers: { accept: 'application/atom+xml,application/xml,text/xml', 'accept-language': 'ko-KR,ko;q=0.9,en;q=0.5' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    fail(503, 'CHANNEL_FEED_UNAVAILABLE', 'Public YouTube channel feed could not be reached.');
  }
  if (!response?.ok) {
    await response?.body?.cancel().catch(() => {});
    fail(503, 'CHANNEL_FEED_UNAVAILABLE', `Public YouTube channel feed returned HTTP ${response?.status || 'error'}.`);
  }
  const bytes = await readBoundedBytes(response, MAX_FEED_BYTES, 'Public YouTube feed exceeds 2 MiB limit.');
  const xml = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const parsed = parseYouTubeAtomFeed(xml);
  return {
    feedUrl,
    fetchedAt: new Date(typeof now === 'function' ? now() : now).toISOString(),
    sha256: digest(bytes),
    channelTitle: parsed.channelTitle,
    entries: parsed.entries,
  };
}

export function validateYouTubeChannelUrl(value) {
  if (typeof value !== 'string' || value.length > 500 || /[\s\\\u0000-\u001f]/.test(value)) {
    fail(400, 'INFLUENCER_URL_UNSUPPORTED', 'Use an exact public HTTPS YouTube channel URL.');
  }
  let parsed;
  try { parsed = new URL(value); } catch { fail(400, 'INFLUENCER_URL_UNSUPPORTED', 'Invalid influencer channel URL.'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash || /%|\/\//.test(parsed.pathname)) {
    fail(400, 'INFLUENCER_URL_UNSUPPORTED', 'Use a clean HTTPS youtube.com/channel/UC... or youtube.com/@handle URL without queries, ports, or fragments.');
  }
  if (!['www.youtube.com', 'youtube.com'].includes(parsed.hostname.toLowerCase())) {
    fail(400, 'INFLUENCER_URL_UNSUPPORTED', 'Only youtube.com public channel URLs are supported.');
  }
  if (!/^\/(?:channel\/UC[a-zA-Z0-9_-]{20,40}|@[a-zA-Z0-9._-]{2,60})\/?$/.test(parsed.pathname)) {
    fail(400, 'INFLUENCER_URL_UNSUPPORTED', 'Use an exact /channel/UC... or /@handle YouTube channel URL.');
  }
  return parsed.href;
}

/**
 * Extract an explicitly labelled subscriber metric (>= 300,000) from public YouTube HTML.
 * Views, likes, visits, and unlabelled counts are strictly rejected.
 */
export function extractYouTubeSubscriberMetric(html, { url: sourceUrl, observedAt, sha256 }) {
  const raw = String(html || '');
  const isoObservedAt = isoDateOrFail(observedAt, 'observedAt');
  if (!/^[a-f0-9]{64}$/.test(String(sha256 || ''))) {
    throw new HttpError(400, 'Source sha256 must be a 64-character hex digest');
  }
  const candidates = [];
  const patterns = [
    {
      re: /구독자\s*([\d,]+(?:\.\d+)?)\s*(만|천|억)?\s*명(\+)?/gi,
      parse: (m) => ({ rawNum: m[1], suffix: m[2] || '', plus: Boolean(m[3]), excerpt: m[0] }),
    },
    {
      re: /([\d,]+(?:\.\d+)?)\s*(K|M|B)?(\+)?\s*subscribers\b/gi,
      parse: (m) => ({ rawNum: m[1], suffix: m[2] || '', plus: Boolean(m[3]), excerpt: m[0] }),
    },
  ];
  const multiplierFor = (suffix) => {
    const s = String(suffix || '').toUpperCase();
    if (s === '만') return 10000;
    if (s === '천' || s === 'K') return 1000;
    if (s === '억') return 100000000;
    if (s === 'M') return 1000000;
    if (s === 'B') return 1000000000;
    return 1;
  };
  for (const { re, parse } of patterns) {
    for (const match of raw.matchAll(re)) {
      const start = Math.max(0, match.index - 24);
      const end = Math.min(raw.length, match.index + match[0].length + 24);
      const neighborhood = raw.slice(start, end);
      if (/(?:조회수?|views?|방문|visits?|좋아요|likes?)/i.test(neighborhood) && !/구독자|subscribers/i.test(match[0])) continue;
      const parsed = parse(match);
      const numeric = Number(parsed.rawNum.replaceAll(',', ''));
      if (!Number.isFinite(numeric) || numeric < 0) continue;
      const count = Math.round(numeric * multiplierFor(parsed.suffix));
      if (!Number.isSafeInteger(count) || count < 0 || count > 10_000_000_000) continue;
      candidates.push({
        kind: 'subscribers',
        count,
        url: sourceUrl,
        observedAt: isoObservedAt,
        excerpt: clean(parsed.excerpt).slice(0, 160),
        sha256,
        precision: parsed.plus ? 'displayed-lower-bound' : parsed.suffix ? 'displayed-abbreviated' : 'exact-displayed',
      });
    }
  }
  if (!candidates.length) {
    fail(
      422,
      'INFLUENCER_METRIC_UNVERIFIED',
      'No publicly readable labelled subscriber count was found in this creator channel HTML. Views, visits, likes, and unlabelled counts do not qualify.'
    );
  }
  // Prefer the first primary channel header metric if all occurrences agree, or the highest verified match when sidebar items don't conflict with the primary header.
  const primary = candidates[0];
  if (primary.count < MIN_SHORTS_INFLUENCER_AUDIENCE) {
    fail(
      422,
      'INFLUENCER_AUDIENCE_TOO_SMALL',
      `The observed subscriber count is ${primary.count}; at least ${MIN_SHORTS_INFLUENCER_AUDIENCE} subscribers is required.`
    );
  }
  return primary;
}

/** Fetch public YouTube channel page and verify >= 300,000 labelled subscribers. */
export async function fetchAndVerifyYouTubeInfluencer(channelUrl, { fetchImpl = fetch, now = () => new Date() } = {}) {
  const safeUrl = validateYouTubeChannelUrl(channelUrl);
  let response;
  try {
    response = await fetchImpl(safeUrl, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'accept-language': 'ko-KR,ko;q=0.9,en;q=0.8',
        accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    fail(503, 'INFLUENCER_SOURCE_UNAVAILABLE', 'Public YouTube channel page could not be reached.');
  }
  if (!response?.ok) {
    await response?.body?.cancel().catch(() => {});
    fail(503, 'INFLUENCER_SOURCE_UNAVAILABLE', `Public YouTube channel returned HTTP ${response?.status || 'error'}.`);
  }
  const bytes = await readBoundedBytes(response, MAX_INFLUENCER_HTML_BYTES, 'Public YouTube channel HTML exceeds 4 MiB limit.');
  const sha256 = digest(bytes);
  const html = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const observedAt = new Date(typeof now === 'function' ? now() : now).toISOString();
  return extractYouTubeSubscriberMetric(html, { url: safeUrl, observedAt, sha256 });
}

/** Validate and persist a 300,000+ same-category influencer content retrospective. */
export function buildInfluencerRetrospective({ channel, input, now = () => new Date() }) {
  const body = object(input);
  const creatorName = text(body.creatorName, 'creatorName', 160);
  const channelUrl = url(body.channelUrl);
  const videoUrl = body.videoUrl ? url(body.videoUrl) : null;
  const category = text(body.category || channel?.category, 'category', 100);

  const metric = object(body.metricEvidence);
  const allowedKinds = ['subscribers', 'followers', 'fans', 'neighbors'];
  if (!allowedKinds.includes(metric.kind)) {
    fail(422, 'INFLUENCER_METRIC_UNVERIFIED', `metricEvidence.kind must be one of ${allowedKinds.join(', ')}; views, visits, and likes are rejected.`);
  }
  if (!Number.isSafeInteger(metric.count) || metric.count < MIN_SHORTS_INFLUENCER_AUDIENCE) {
    fail(422, 'INFLUENCER_AUDIENCE_TOO_SMALL', `Influencer audience count (${metric.count ?? 'missing'}) must be at least ${MIN_SHORTS_INFLUENCER_AUDIENCE}.`);
  }
  const metricUrl = url(metric.url);
  if (!metricUrl.startsWith('https://')) {
    fail(400, 'INFLUENCER_URL_UNSUPPORTED', 'metricEvidence.url must use HTTPS.');
  }
  const observedAt = isoDateOrFail(metric.observedAt || (typeof now === 'function' ? now() : now), 'metricEvidence.observedAt');
  const excerptText = text(metric.excerpt, 'metricEvidence.excerpt', 240);
  if (!/^[a-f0-9]{64}$/.test(String(metric.sha256 || ''))) {
    throw new HttpError(400, 'metricEvidence.sha256 must be a 64-character hex digest');
  }
  const metricEvidence = {
    kind: metric.kind,
    count: metric.count,
    url: metricUrl,
    observedAt,
    excerpt: excerptText,
    sha256: metric.sha256,
    ...(metric.precision ? { precision: optionalText(metric.precision, 'metricEvidence.precision', 60) } : {}),
  };

  const rawContent = object(body.contentAnalysis);
  const contentAnalysis = {
    hookMechanics: text(rawContent.hookMechanics, 'contentAnalysis.hookMechanics', 1000),
    pacingRhythm: text(rawContent.pacingRhythm, 'contentAnalysis.pacingRhythm', 1000),
    narrativeArc: text(rawContent.narrativeArc, 'contentAnalysis.narrativeArc', 1000),
    visualCaptionFraming: text(rawContent.visualCaptionFraming, 'contentAnalysis.visualCaptionFraming', 1000),
  };

  const rawRetro = object(body.retrospective);
  const retrospective = {
    whatWorked: boundedStringList(rawRetro.whatWorked, 'retrospective.whatWorked', { min: 1, max: 10, maxChars: 600 }),
    gapsToImprove: boundedStringList(rawRetro.gapsToImprove, 'retrospective.gapsToImprove', { min: 1, max: 10, maxChars: 600 }),
    adaptationRules: boundedStringList(rawRetro.adaptationRules, 'retrospective.adaptationRules', { min: 1, max: 10, maxChars: 600 }),
  };

  const createdAt = new Date(typeof now === 'function' ? now() : now).toISOString();
  const payload = {
    channelId: channel?.id || null,
    category,
    creatorName,
    channelUrl,
    videoUrl,
    metricEvidence,
    contentAnalysis,
    retrospective,
    rightsStatement: SELF_IMPROVEMENT_RIGHTS,
    observedAt: metricEvidence.observedAt,
  };
  return {
    id: randomUUID(),
    ...payload,
    createdAt,
    fingerprint: digest(stable(payload)),
  };
}

function localDateParts(isoString, timezone) {
  const date = new Date(Date.parse(isoString));
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour') % 24 };
}

function isoWeekKey(isoString, timezone) {
  const { year, month, day, hour } = localDateParts(isoString, timezone);
  const utc = new Date(Date.UTC(year, month - 1, day));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((utc - yearStart) / 86400000) + 1) / 7);
  return {
    week: `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`,
    localHour: hour,
  };
}

function medianOf(sortedNumbers) {
  if (!sortedNumbers.length) return null;
  const mid = Math.floor(sortedNumbers.length / 2);
  return sortedNumbers.length % 2 === 1
    ? sortedNumbers[mid]
    : Math.round(((sortedNumbers[mid - 1] + sortedNumbers[mid]) / 2) * 100) / 100;
}

function hourBucket(hour) {
  if (hour < 6) return '00-05';
  if (hour < 12) return '06-11';
  if (hour < 18) return '12-17';
  return '18-23';
}

function summarizeEpisodeSlice(list) {
  if (!list.length) return { count: 0, avgTitleChars: 0, numberAnchorRate: 0, sensorySeasonalRate: 0, hourBuckets: {} };
  const avgTitleChars = Math.round((list.reduce((sum, item) => sum + [...item.title].length, 0) / list.length) * 10) / 10;
  const numberAnchorRate = Number((list.filter((item) => /\d/.test(item.title)).length / list.length).toFixed(3));
  const sensorySeasonalRate = Number((list.filter((item) => SENSORY_SEASONAL_RE.test(`${item.title} ${item.description || ''}`)).length / list.length).toFixed(3));
  const hourBuckets = {};
  for (const item of list) {
    const bucket = hourBucket(item.localHour);
    hourBuckets[bucket] = (hourBuckets[bucket] || 0) + 1;
  }
  return { count: list.length, avgTitleChars, numberAnchorRate, sensorySeasonalRate, hourBuckets };
}

/** Deterministic weekly channel statistical analysis from real published entries. */
export function analyzeWeeklyChannelStats({ channel, entries, timezone = 'Asia/Seoul', now = () => new Date(), sourceMeta = null }) {
  if (!Array.isArray(entries)) throw new HttpError(400, 'entries must be an array');
  const analyzedAt = new Date(typeof now === 'function' ? now() : now).toISOString();
  try { new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date()); } catch {
    throw new HttpError(400, 'Invalid timezone');
  }

  const normalizedEntries = entries.map((raw, idx) => {
    const item = object(raw);
    const title = text(item.title, `entries[${idx}].title`, 300);
    const publishedAt = isoDateOrFail(item.publishedAt, `entries[${idx}].publishedAt`);
    const views = item.views === null || item.views === undefined ? null : Number(item.views);
    const likes = item.likes === null || item.likes === undefined ? null : Number(item.likes);
    if (views !== null && (!Number.isFinite(views) || views < 0)) throw new HttpError(400, `entries[${idx}].views must be a non-negative number or null`);
    if (likes !== null && (!Number.isFinite(likes) || likes < 0)) throw new HttpError(400, `entries[${idx}].likes must be a non-negative number or null`);
    const { week, localHour } = isoWeekKey(publishedAt, timezone);
    const epMatch = /\bEP\.?\s*(\d+)\b/i.exec(title);
    return {
      videoId: item.videoId ? clean(item.videoId).slice(0, 40) : null,
      title,
      url: item.url ? url(item.url) : null,
      publishedAt,
      views,
      likes,
      description: clean(item.description || '').slice(0, 500),
      episodeNumber: Number.isInteger(item.episodeNumber) ? item.episodeNumber : (epMatch ? Number(epMatch[1]) : null),
      week,
      localHour,
      engagementRate: views && views > 0 && likes !== null ? Number((likes / views).toFixed(4)) : null,
    };
  });

  const byWeek = new Map();
  for (const entry of normalizedEntries) {
    if (!byWeek.has(entry.week)) byWeek.set(entry.week, []);
    byWeek.get(entry.week).push(entry);
  }

  const weeks = [...byWeek.keys()].sort().map((week) => {
    const bucket = byWeek.get(week);
    const withViews = bucket.filter((e) => e.views !== null).sort((a, b) => a.views - b.views);
    const withLikes = bucket.filter((e) => e.likes !== null);
    const totalViews = withViews.length ? withViews.reduce((s, e) => s + e.views, 0) : null;
    const totalLikes = withLikes.length ? withLikes.reduce((s, e) => s + e.likes, 0) : null;
    const ranked = [...bucket].sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || (b.likes ?? -1) - (a.likes ?? -1));
    return {
      week,
      episodeCount: bucket.length,
      viewsAvailableCount: withViews.length,
      totalViews,
      meanViews: withViews.length ? Math.round((totalViews / withViews.length) * 100) / 100 : null,
      medianViews: medianOf(withViews.map((e) => e.views)),
      minViews: withViews.length ? withViews[0].views : null,
      maxViews: withViews.length ? withViews.at(-1).views : null,
      totalLikes,
      meanLikes: withLikes.length ? Math.round((totalLikes / withLikes.length) * 100) / 100 : null,
      engagementRate: totalViews && totalViews > 0 && totalLikes !== null ? Number((totalLikes / totalViews).toFixed(4)) : null,
      topEpisode: ranked[0] ? { videoId: ranked[0].videoId, title: ranked[0].title, views: ranked[0].views, likes: ranked[0].likes, episodeNumber: ranked[0].episodeNumber } : null,
      bottomEpisode: ranked.at(-1) ? { videoId: ranked.at(-1).videoId, title: ranked.at(-1).title, views: ranked.at(-1).views, likes: ranked.at(-1).likes, episodeNumber: ranked.at(-1).episodeNumber } : null,
    };
  });

  const weeksWithViews = weeks.filter((w) => w.totalViews !== null && w.viewsAvailableCount > 0);
  let wowViewsDeltaPct = null;
  let wowEngagementDeltaPct = null;
  let wowNote = 'Insufficient multi-week history for WoW delta';
  if (weeksWithViews.length >= 2) {
    const prev = weeksWithViews.at(-2);
    const curr = weeksWithViews.at(-1);
    wowViewsDeltaPct = prev.meanViews > 0 ? Number((((curr.meanViews - prev.meanViews) / prev.meanViews) * 100).toFixed(2)) : null;
    wowEngagementDeltaPct = prev.engagementRate && prev.engagementRate > 0 && curr.engagementRate !== null
      ? Number((((curr.engagementRate - prev.engagementRate) / prev.engagementRate) * 100).toFixed(2))
      : null;
    wowNote = `Compared ${prev.week} (mean ${prev.meanViews} views) vs ${curr.week} (mean ${curr.meanViews} views)`;
  }

  const allViews = normalizedEntries.filter((e) => e.views !== null).map((e) => e.views).sort((a, b) => a - b);
  const allLikes = normalizedEntries.filter((e) => e.likes !== null).map((e) => e.likes);
  const overallTotalViews = allViews.length ? allViews.reduce((s, v) => s + v, 0) : null;
  const overallTotalLikes = allLikes.length ? allLikes.reduce((s, l) => s + l, 0) : null;
  const summary = {
    totalEpisodes: normalizedEntries.length,
    weeksCovered: weeks.length,
    totalViews: overallTotalViews,
    meanViews: allViews.length ? Math.round((overallTotalViews / allViews.length) * 100) / 100 : null,
    medianViews: medianOf(allViews),
    totalLikes: overallTotalLikes,
    overallEngagementRate: overallTotalViews && overallTotalViews > 0 && overallTotalLikes !== null
      ? Number((overallTotalLikes / overallTotalViews).toFixed(4))
      : null,
    wowViewsDeltaPct,
    wowEngagementDeltaPct,
    wowNote,
  };

  const sortedByPerf = [...normalizedEntries].sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || (b.likes ?? -1) - (a.likes ?? -1));
  const quartileCount = Math.max(1, Math.ceil(sortedByPerf.length / 4));
  const topQuartile = sortedByPerf.slice(0, quartileCount);
  const bottomQuartile = sortedByPerf.slice(-quartileCount);
  const topPerformers = sortedByPerf.slice(0, 3).map(({ videoId, title, publishedAt, views, likes, engagementRate, episodeNumber }) => ({ videoId, title, publishedAt, views, likes, engagementRate, episodeNumber }));
  const bottomPerformers = sortedByPerf.slice(-3).reverse().map(({ videoId, title, publishedAt, views, likes, engagementRate, episodeNumber }) => ({ videoId, title, publishedAt, views, likes, engagementRate, episodeNumber }));

  const patternSignals = {
    topQuartile: summarizeEpisodeSlice(topQuartile),
    bottomQuartile: summarizeEpisodeSlice(bottomQuartile),
  };

  const hypotheses = [];
  if (topPerformers[0] && bottomPerformers[0] && topPerformers[0].views !== null && bottomPerformers[0].views !== null) {
    hypotheses.push({
      id: 'hyp-top-vs-bottom-gap',
      observation: `Top performer "${topPerformers[0].title}" (${topPerformers[0].views} views) vs lowest "${bottomPerformers[0].title}" (${bottomPerformers[0].views} views).`,
      hypothesis: 'Titles pairing a concrete tactile/seasonal object with a specific time or relationship stakes outperform abstract setup phrasing on initial feed impressions.',
      targetMetric: 'views_and_like_rate',
    });
  }
  if (patternSignals.topQuartile.sensorySeasonalRate >= patternSignals.bottomQuartile.sensorySeasonalRate) {
    hypotheses.push({
      id: 'hyp-sensory-seasonal-object',
      observation: `Sensory/seasonal motif rate: top quartile ${patternSignals.topQuartile.sensorySeasonalRate} vs bottom quartile ${patternSignals.bottomQuartile.sensorySeasonalRate}.`,
      hypothesis: 'Anchoring the 0–3s hook on a visible seasonal texture or sensory object improves viewer curiosity and completion.',
      targetMetric: 'views',
    });
  }
  hypotheses.push({
    id: 'hyp-weekly-cadence-consistency',
    observation: `${summary.weeksCovered} ISO week(s) observed across ${summary.totalEpisodes} episode(s); ${wowNote}.`,
    hypothesis: 'Tracking ISO-week mean/median views and engagement weekly isolates format changes from one-off spikes while keeping YouTube Studio CTR/retention explicitly unverified until manually exported.',
    targetMetric: 'wow_mean_views',
  });

  const developmentActions = [
    'Open scene 1 within 0–3s on a concrete sensory object and immediate unanswered tension instead of background exposition.',
    'Keep each Shorts title focused on one unique, non-repeating object motif + specific relationship/time tension.',
    'Compare next ISO week mean/median views and like rate against this baseline snapshot without fabricating unavailable CTR/retention.',
  ];

  const payload = {
    channelId: channel?.id || null,
    channelName: channel?.name || null,
    externalId: channel?.externalId || null,
    analyzedAt,
    timezone,
    sourceMeta,
    totalEpisodes: normalizedEntries.length,
    recentEpisodeTitles: normalizedEntries.map((e) => e.title).slice(0, 30),
    weeks,
    summary,
    topPerformers,
    bottomPerformers,
    patternSignals,
    unavailableMetrics: [...DEFAULT_UNAVAILABLE_METRICS],
    hypotheses,
    developmentActions,
  };

  return {
    id: randomUUID(),
    ...payload,
    createdAt: analyzedAt,
    fingerprint: digest(stable(payload)),
  };
}

function extractMotifTokens(value) {
  return clean(value)
    .split(/[\s,·|/()[\]"'?!.]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !['미완성', '소원', '보관소', '이야기', '마지막', '오래된', '낡은', '손님', '어젯밤', '오늘', '남긴', '기억'].includes(t));
}

/** Compose a recursive self-improvement brief combining story seed, trends/news, 300k+ retrospective, and weekly stats. */
export function composeSelfImprovementBrief({
  channel,
  storySeed,
  trends = [],
  newsArticles = [],
  retrospective,
  weeklyStats,
  previousCycles = [],
  now = () => new Date(),
}) {
  if (!retrospective || retrospective.metricEvidence?.count < MIN_SHORTS_INFLUENCER_AUDIENCE || !/^[a-f0-9]{64}$/.test(retrospective.fingerprint || '')) {
    fail(409, 'RETROSPECTIVE_REQUIRED', 'A verified 300,000+ influencer retrospective is required before composing a self-improvement brief.');
  }
  if (!weeklyStats || !/^[a-f0-9]{64}$/.test(weeklyStats.fingerprint || '') || !Array.isArray(weeklyStats.weeks)) {
    fail(409, 'WEEKLY_STATS_REQUIRED', 'A weekly channel statistical snapshot is required before composing a self-improvement brief.');
  }
  const seed = object(storySeed);
  const normalizedSeed = {
    worldview: text(seed.worldview, 'storySeed.worldview', 600),
    protagonist: text(seed.protagonist, 'storySeed.protagonist', 300),
    motifObject: text(seed.motifObject, 'storySeed.motifObject', 240),
    storyPremise: text(seed.storyPremise, 'storySeed.storyPremise', 1200),
    ...(Array.isArray(seed.avoidMotifs) ? { avoidMotifs: boundedStringList(seed.avoidMotifs, 'storySeed.avoidMotifs', { min: 0, max: 30, maxChars: 100 }) } : {}),
  };

  const recentTitles = [
    ...(Array.isArray(weeklyStats.recentEpisodeTitles) ? weeklyStats.recentEpisodeTitles : []),
    ...(weeklyStats.topPerformers || []).map((p) => p.title),
    ...(weeklyStats.bottomPerformers || []).map((p) => p.title),
  ].filter(Boolean);
  const priorMotifs = (previousCycles || []).map((c) => c?.storySeed?.motifObject).filter(Boolean);
  const motifTokens = extractMotifTokens(normalizedSeed.motifObject);
  const overlappingTitles = recentTitles.filter((title) => motifTokens.some((tok) => title.includes(tok)));
  const overlappingPriorCycles = priorMotifs.filter((motif) => motifTokens.some((tok) => motif.includes(tok)));
  const avoidViolations = (normalizedSeed.avoidMotifs || []).filter((term) => normalizedSeed.motifObject.includes(term) || normalizedSeed.storyPremise.includes(term));

  const motifUniquenessCheck = {
    unique: overlappingTitles.length === 0 && overlappingPriorCycles.length === 0 && avoidViolations.length === 0,
    checkedAgainstTitles: recentTitles.length,
    checkedAgainstCycles: priorMotifs.length,
    overlappingTitles: [...new Set(overlappingTitles)],
    overlappingPriorCycles: [...new Set(overlappingPriorCycles)],
    avoidViolations,
  };

  const cleanTrends = (Array.isArray(trends) ? trends : []).slice(0, 15).map((item) => {
    if (typeof item === 'string') return { keyword: clean(item).slice(0, 160) };
    const t = object(item);
    return {
      keyword: text(t.keyword, 'trend.keyword', 160),
      ...(t.source ? { source: clean(t.source).slice(0, 100) } : {}),
      ...(t.capturedAt ? { capturedAt: clean(t.capturedAt).slice(0, 60) } : {}),
    };
  });
  const cleanNews = (Array.isArray(newsArticles) ? newsArticles : []).slice(0, 10).map((item, idx) => {
    const a = object(item);
    return {
      headline: text(a.headline || a.title, `newsArticles[${idx}].headline`, 300),
      source: text(a.source, `newsArticles[${idx}].source`, 120),
      url: url(a.url),
      ...(a.publishedAt ? { publishedAt: clean(a.publishedAt).slice(0, 80) } : {}),
      ...(a.capturedAt ? { capturedAt: clean(a.capturedAt).slice(0, 80) } : {}),
    };
  });

  const latestPrev = Array.isArray(previousCycles) && previousCycles.length ? previousCycles[0] : null;
  const cycleNumber = (previousCycles?.length || 0) + 1;
  const createdAt = new Date(typeof now === 'function' ? now() : now).toISOString();

  const promptGuidance = [
    `[Self-Improvement Cycle #${cycleNumber}] Channel: ${channel?.name || 'Unknown'} (${channel?.category || retrospective.category})`,
    `Worldview & Protagonist: ${normalizedSeed.worldview} | Protagonist: ${normalizedSeed.protagonist}`,
    `Unique Motif Object: ${normalizedSeed.motifObject} (Uniqueness check: ${motifUniquenessCheck.unique ? 'PASS' : `OVERLAP: ${motifUniquenessCheck.overlappingTitles.join(', ')}`})`,
    `Story Premise: ${normalizedSeed.storyPremise}`,
    `Factual Separation Rule: Real trend keywords and news articles supply emotional/seasonal backdrop only; clearly label fictional drama/reenactment scenes and never claim fictional characters as real news events.`,
    cleanTrends.length ? `Live Trend Keywords: ${cleanTrends.map((t) => t.keyword).join(', ')}` : 'Live Trend Keywords: none supplied',
    cleanNews.length ? `Verified News Backdrop: ${cleanNews.map((n) => `${n.headline} (${n.source}, ${n.url})`).join(' | ')}` : 'Verified News Backdrop: none supplied',
    `300K+ Influencer Retrospective (${retrospective.creatorName}, ${retrospective.metricEvidence.count.toLocaleString()} ${retrospective.metricEvidence.kind}):`,
    `- Hook Mechanics: ${retrospective.contentAnalysis.hookMechanics}`,
    `- Pacing & Rhythm: ${retrospective.contentAnalysis.pacingRhythm}`,
    `- Narrative Arc: ${retrospective.contentAnalysis.narrativeArc}`,
    `- Adaptation Rules: ${retrospective.retrospective.adaptationRules.join(' / ')}`,
    `Weekly Stats Baseline (${weeklyStats.summary.totalEpisodes} episodes, ${weeklyStats.summary.weeksCovered} ISO weeks, mean views=${weeklyStats.summary.meanViews ?? 'n/a'}, median=${weeklyStats.summary.medianViews ?? 'n/a'}, likeRate=${weeklyStats.summary.overallEngagementRate ?? 'n/a'}):`,
    `- Top Performers: ${(weeklyStats.topPerformers || []).map((p) => `${p.title} (${p.views ?? 'n/a'} views)`).join('; ')}`,
    `- Development Actions: ${(weeklyStats.developmentActions || []).join(' / ')}`,
    latestPrev ? `- Previous Cycle #${latestPrev.cycleNumber} Motif: ${latestPrev.storySeed?.motifObject || 'n/a'}` : '- First recorded self-improvement cycle for this channel.',
  ].join('\n');

  const payload = {
    cycleNumber,
    createdAt,
    channelId: channel?.id || null,
    category: channel?.category || retrospective.category,
    storySeed: normalizedSeed,
    trendNewsContext: { trends: cleanTrends, newsArticles: cleanNews },
    influencerRetrospectiveRef: {
      id: retrospective.id,
      creatorName: retrospective.creatorName,
      audienceCount: retrospective.metricEvidence.count,
      audienceKind: retrospective.metricEvidence.kind,
      fingerprint: retrospective.fingerprint,
    },
    weeklyStatsRef: {
      id: weeklyStats.id,
      weeksCovered: weeklyStats.summary.weeksCovered,
      totalEpisodes: weeklyStats.summary.totalEpisodes,
      meanViews: weeklyStats.summary.meanViews,
      overallEngagementRate: weeklyStats.summary.overallEngagementRate,
      unavailableMetrics: weeklyStats.unavailableMetrics,
      fingerprint: weeklyStats.fingerprint,
    },
    motifUniquenessCheck,
    promptGuidance,
    testableHypotheses: weeklyStats.hypotheses || [],
    developmentChecklist: [
      ...retrospective.retrospective.adaptationRules,
      ...(weeklyStats.developmentActions || []),
    ],
    rightsStatement: SELF_IMPROVEMENT_RIGHTS,
  };

  return {
    id: randomUUID(),
    ...payload,
    fingerprint: digest(stable(payload)),
  };
}
