import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fetchChannelPublicFeed, analyzeWeeklyChannelStats, fetchAndVerifyYouTubeInfluencer } from '../server/shorts-self-improve.mjs';
import { fetchGoogleNews } from '../server/workflows.mjs';

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next && !next.startsWith('--')) {
      options[key] = next;
      i++;
    } else {
      options[key] = 'true';
    }
  }
  return { command, options };
}

async function emit(result, outPath) {
  const serialized = `${JSON.stringify(result, null, 2)}\n`;
  if (outPath) {
    const resolved = path.resolve(outPath);
    await mkdir(path.dirname(resolved), { recursive: true });
    await writeFile(resolved, serialized, 'utf8');
  }
  process.stdout.write(serialized);
}

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (command === 'weekly-stats') {
    const channelId = options['channel-id'];
    if (!channelId) throw new Error('Usage: weekly-stats --channel-id <UC...> [--out <path>]');
    const feed = await fetchChannelPublicFeed(channelId);
    const analysis = analyzeWeeklyChannelStats({
      channel: { id: null, name: feed.channelTitle || channelId, externalId: channelId },
      entries: feed.entries,
      sourceMeta: { mode: 'youtube-atom-feed', feedUrl: feed.feedUrl, fetchedAt: feed.fetchedAt, sha256: feed.sha256, channelTitle: feed.channelTitle },
    });
    return emit(analysis, options.out);
  }
  if (command === 'verify-influencer') {
    const targetUrl = options.url;
    if (!targetUrl) throw new Error('Usage: verify-influencer --url <https://www.youtube.com/...> [--out <path>]');
    const metric = await fetchAndVerifyYouTubeInfluencer(targetUrl);
    return emit(metric, options.out);
  }
  if (command === 'trends-news') {
    const query = options.query || '겨울 감성 일상';
    const maxArticles = Number(options['max-articles'] || 5);
    const [trendsRes, news] = await Promise.all([
      fetch('https://trends.google.com/trending/rss?geo=KR', { signal: AbortSignal.timeout(8000) }).then(async (r) => ({ ok: r.ok, status: r.status, xml: await r.text() })),
      fetchGoogleNews(query, maxArticles, fetch),
    ]);
    const trendKeywords = trendsRes.ok
      ? [...trendsRes.xml.matchAll(/<title>([^<]+)<\/title>/g)].slice(1, 21).map((m) => m[1].trim()).filter(Boolean)
      : [];
    return emit({ observedAt: new Date().toISOString(), trendKeywords, news }, options.out);
  }
  throw new Error('Unknown command. Use: weekly-stats | verify-influencer | trends-news');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error?.message || error);
    process.exitCode = 1;
  });
}
