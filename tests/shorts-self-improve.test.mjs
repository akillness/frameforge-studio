import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';
import {
  MIN_SHORTS_INFLUENCER_AUDIENCE,
  parseYouTubeAtomFeed,
  extractYouTubeSubscriberMetric,
  buildInfluencerRetrospective,
  analyzeWeeklyChannelStats,
  composeSelfImprovementBrief,
} from '../server/shorts-self-improve.mjs';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const SAMPLE_FEED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>미완성 소원 보관소</title>
  <entry>
    <yt:videoId>vid1</yt:videoId>
    <title>한 번도 두르지 못한 빨간 목도리가 남긴 온도 | 미완성 소원 보관소 EP.71</title>
    <link rel="alternate" href="https://www.youtube.com/shorts/vid1"/>
    <published>2026-11-29T23:30:39+00:00</published>
    <media:group>
      <media:description>첫눈 내리던 간이역의 빨간 털목도리 이야기</media:description>
      <media:community>
        <media:starRating count="4"/>
        <media:statistics views="320"/>
      </media:community>
    </media:group>
  </entry>
  <entry>
    <yt:videoId>vid2</yt:videoId>
    <title>첫 자취방 겨울을 버텨낸 월급봉투 | 미완성 소원 보관소 EP.76</title>
    <link rel="alternate" href="https://www.youtube.com/shorts/vid2"/>
    <published>2026-11-30T08:30:03+00:00</published>
    <media:group>
      <media:description>사회초년 겨울 기억극</media:description>
      <media:community>
        <media:starRating count="2"/>
        <media:statistics views="59"/>
      </media:community>
    </media:group>
  </entry>
  <entry>
    <yt:videoId>vid3</yt:videoId>
    <title>어릴 적 형과 불던 낡은 하모니카에 멈춰 선 밤 | 미완성 소원 보관소 EP.74</title>
    <link rel="alternate" href="https://www.youtube.com/shorts/vid3"/>
    <published>2026-12-01T02:30:08+00:00</published>
    <media:group>
      <media:description>비 내리던 날의 하모니카</media:description>
      <media:community>
        <media:starRating count="4"/>
        <media:statistics views="103"/>
      </media:community>
    </media:group>
  </entry>
</feed>`;

test('influencer subscriber extraction enforces 300,000+ threshold and rejects views/likes/unlabelled counts', () => {
  assert.equal(MIN_SHORTS_INFLUENCER_AUDIENCE, 300000);
  const url = 'https://www.youtube.com/channel/UChgOgRNxrtCcVARDQT_c-Zg';
  const observedAt = '2026-12-06T15:00:00.000Z';

  const belowHtml = '<div>구독자 299,999명</div>';
  assert.throws(
    () => extractYouTubeSubscriberMetric(belowHtml, { url, observedAt, sha256: sha256(belowHtml) }),
    (err) => err.status === 422 && err.code === 'INFLUENCER_AUDIENCE_TOO_SMALL'
  );

  const viewsOnlyHtml = '<div>조회수 1,440,000회 좋아요 52,000 방문 900,000</div>';
  assert.throws(
    () => extractYouTubeSubscriberMetric(viewsOnlyHtml, { url, observedAt, sha256: sha256(viewsOnlyHtml) }),
    (err) => err.status === 422 && err.code === 'INFLUENCER_METRIC_UNVERIFIED'
  );

  const krHtml = '<span>구독자 144만명</span>';
  const kr = extractYouTubeSubscriberMetric(krHtml, { url, observedAt, sha256: sha256(krHtml) });
  assert.equal(kr.kind, 'subscribers');
  assert.equal(kr.count, 1440000);
  assert.equal(kr.sha256, sha256(krHtml));

  const enHtml = '<span>1.42M subscribers</span>';
  const en = extractYouTubeSubscriberMetric(enHtml, { url, observedAt, sha256: sha256(enHtml) });
  assert.equal(en.kind, 'subscribers');
  assert.equal(en.count, 1420000);
});

test('parseYouTubeAtomFeed and analyzeWeeklyChannelStats compute ISO-week buckets and keep unavailable Studio metrics explicit', () => {
  const parsed = parseYouTubeAtomFeed(SAMPLE_FEED_XML);
  assert.equal(parsed.channelTitle, '미완성 소원 보관소');
  assert.equal(parsed.entries.length, 3);
  assert.equal(parsed.entries[0].episodeNumber, 71);
  assert.equal(parsed.entries[0].views, 320);

  // 2026-11-29T23:30:39Z is 2026-11-30 08:30:39 KST (ISO week 2026-W49); add an earlier week entry to test WoW delta
  const stats = analyzeWeeklyChannelStats({
    channel: { id: 'ch-wish', name: '미완성 소원 보관소', externalId: 'UC-fIyvnGO6istXfiRQ7Lq8w' },
    entries: [
      { videoId: 'prev1', title: '이전 주 에피소드 | EP.65', publishedAt: '2026-11-24T05:00:00Z', views: 100, likes: 1 },
      ...parsed.entries,
    ],
    timezone: 'Asia/Seoul',
  });

  assert.equal(stats.weeks.length, 2);
  assert.equal(stats.weeks[0].week, '2026-W48');
  assert.equal(stats.weeks[0].meanViews, 100);
  assert.equal(stats.weeks[1].week, '2026-W49');
  assert.equal(stats.weeks[1].episodeCount, 3);
  assert.equal(stats.weeks[1].totalViews, 482);
  assert.equal(stats.weeks[1].medianViews, 103);
  assert.equal(stats.summary.wowViewsDeltaPct, 60.67);
  assert.deepEqual(stats.unavailableMetrics, ['ctr', 'averageViewDuration', 'retentionCurve', 'impressions']);
  assert.ok(stats.hypotheses.length >= 2);
  assert.match(stats.fingerprint, /^[a-f0-9]{64}$/);
});

test('composeSelfImprovementBrief enforces prerequisites, checks motif uniqueness, and feeds workflow research/script nodes', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ff-shorts-si-'));
  const fetchImpl = async (target) => {
    if (String(target).includes('feeds/videos.xml')) {
      return new Response(SAMPLE_FEED_XML, { status: 200, headers: { 'content-type': 'application/atom+xml' } });
    }
    if (String(target).includes('youtube.com/channel/UChgOgRNxrtCcVARDQT_c-Zg')) {
      return new Response('<html><span>구독자 144만명</span></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    throw new Error(`Unexpected fetch ${target}`);
  };
  let capturedScriptPrompt = '';
  const server = createApp({
    dataDir,
    loginToken: '',
    publicOrigin: '',
    selfImprovementOptions: { fetchImpl },
    integrations: {
      integrationStatus: async () => ({}),
      runAgent: async (agent, prompt, episode) => {
        capturedScriptPrompt = prompt;
        return {
          message: `${agent} ok`,
          scenes: episode.scenes.map((s, idx) => ({ ...s, id: `sc-${idx + 1}`, kind: 'title', layout: 'center' })),
        };
      },
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (route, body, method = 'POST') => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = await res.json();
    return { status: res.status, json };
  };

  const chRes = await api('/api/channels', {
    name: '미완성 소원 보관소',
    category: 'drama',
    platform: 'youtube',
    externalId: 'UC-fIyvnGO6istXfiRQ7Lq8w',
  });
  assert.equal(chRes.status, 201);
  const channel = chRes.json;

  // Brief before retrospective/weeklyStats must fail closed with 409
  const missingBrief = await api(`/api/channels/${channel.id}/self-improvement/brief`, {
    storySeed: {
      worldview: '보관소 사장님이 맡겨진 물건의 사연을 들려주는 9:16 기억극',
      protagonist: '보관소 사장님',
      motifObject: '접힌 탁상달력',
      storyPremise: '한 해의 마지막 주에 찾아온 손님의 미완성 소원',
    },
  });
  assert.equal(missingBrief.status, 409);

  // Weekly stats from Atom feed
  const statsRes = await api(`/api/channels/${channel.id}/self-improvement/weekly-stats`, {});
  assert.equal(statsRes.status, 201);
  assert.equal(statsRes.json.totalEpisodes, 3);
  assert.equal(statsRes.json.topPerformers[0].episodeNumber, 71);

  // 300k+ retrospective with live/fixture HTML verification
  const retroRes = await api(`/api/channels/${channel.id}/self-improvement/retrospective`, {
    creatorName: '짧은대본 / ShortPaper',
    fetchChannelUrl: 'https://www.youtube.com/channel/UChgOgRNxrtCcVARDQT_c-Zg',
    videoUrl: 'https://www.youtube.com/watch?v=1ztDwV0Dywk',
    category: 'drama',
    contentAnalysis: {
      hookMechanics: '0~3초 설명 없이 관계의 긴장이 드러나는 소품과 짧은 질문으로 진입',
      pacingRhythm: '장면 전환마다 한 문장 대사와 반응 여백을 배치',
      narrativeArc: '행동 -> 질문 -> 표정 반응 -> 선택 4박자',
      visualCaptionFraming: '인물 시선과 분리된 1줄 자막으로 가독성 유지',
    },
    retrospective: {
      whatWorked: ['EP.71처럼 구체적 사물+시간+온도 제목이 320뷰로 최고 반응'],
      gapsToImprove: ['EP.76처럼 설명형 도입은 초반 이탈 위험'],
      adaptationRules: ['0~3초 물건 클로즈업 훅', '장면당 2줄 이하 자막', '보관소 사장님 마지막 질문으로 댓글 유도'],
    },
  });
  assert.equal(retroRes.status, 201);
  assert.equal(retroRes.json.metricEvidence.count, 1440000);

  // Duplicate motif check flags overlapping object
  const dupBrief = composeSelfImprovementBrief({
    channel,
    storySeed: {
      worldview: '보관소 사장님 기억극',
      protagonist: '보관소 사장님',
      motifObject: '빨간 목도리',
      storyPremise: '다시 등장한 목도리',
    },
    retrospective: retroRes.json,
    weeklyStats: statsRes.json,
  });
  assert.equal(dupBrief.motifUniquenessCheck.unique, false);
  assert.ok(dupBrief.motifUniquenessCheck.overlappingTitles.length >= 1);

  // Clean fresh motif brief persisted via API
  const briefRes = await api(`/api/channels/${channel.id}/self-improvement/brief`, {
    storySeed: {
      worldview: '보관소 사장님이 맡겨진 물건의 기억을 들려주는 9:16 기억극',
      protagonist: '보관소 사장님',
      motifObject: '동그라미 쳐진 12월 31일 탁상달력',
      storyPremise: '연말 한파 속 막차표를 끼워둔 손님의 마지막 약속',
      avoidMotifs: ['목도리', '하모니카', '열쇠'],
    },
    trends: [{ keyword: '연말 한파', source: 'Google Trends KR' }],
    newsArticles: [{ headline: '주말 영하권 추위 속 귀갓길 안전 당부', source: '테스트뉴스', url: 'https://news.example.com/1' }],
  });
  assert.equal(briefRes.status, 201);
  assert.equal(briefRes.json.cycleNumber, 1);
  assert.equal(briefRes.json.motifUniquenessCheck.unique, true);

  const listRes = await api(`/api/channels/${channel.id}/self-improvement`, undefined, 'GET');
  assert.equal(listRes.status, 200);
  assert.equal(listRes.json.cycles.length, 1);
  assert.equal(listRes.json.retrospectives.length, 1);
  assert.equal(listRes.json.weeklyStats.length, 1);

  // Verify research -> script workflow integration surfaces selfImprovement
  const epRes = await api('/api/episodes', {
    channelId: channel.id,
    title: '지워지지 않은 12월 31일의 동그라미 | EP.78',
    topic: '연말 추위 속 남겨진 탁상달력과 마지막 약속',
    category: 'drama',
  });
  assert.equal(epRes.status, 201);
  // Verify research -> script workflow integration surfaces selfImprovement
  const wfRes = await api('/api/workflows', {
    name: 'SI Research & Script Test',
    nodes: [
      { id: 'research', type: 'research', x: 0, y: 0, config: {} },
      { id: 'script', type: 'script', x: 200, y: 0, config: { agent: 'agy', prompt: '테스트 스크립트' } },
    ],
    edges: [{ id: 'e1', source: 'research', target: 'script' }],
  });
  assert.equal(wfRes.status, 201);
  const wfCopy = await api(`/api/workflows/${wfRes.json.id}/copies`, {
    channelId: channel.id,
    episodeId: epRes.json.id,
    expectedTemplateVersion: wfRes.json.version,
  });
  assert.equal(wfCopy.status, 201);
  const scriptRun = await api(`/api/workflows/${wfCopy.json.id}/run`, {
    episodeId: epRes.json.id,
    execution: { mode: 'node', targetNodeId: 'script' },
  });
  assert.equal(scriptRun.status, 202);
  let scriptFinished;
  for (let i = 0; i < 40; i++) {
    const detail = await api(`/api/workflow-runs/${scriptRun.json.id}`, undefined, 'GET');
    scriptFinished = detail.json;
    if (['completed', 'failed'].includes(scriptFinished.status)) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(scriptFinished.status, 'completed');
  const researchOut = scriptFinished.nodeRuns.find((n) => n.nodeId === 'research').output;
  assert.equal(researchOut.selfImprovement.latestCycle.id, briefRes.json.id);
  assert.equal(researchOut.selfImprovement.latestRetrospective.metricEvidence.count, 1440000);
  assert.equal(researchOut.selfImprovement.latestWeeklyStats.id, statsRes.json.id);
  assert.match(capturedScriptPrompt, /Self-improvement guidance \(300k\+ retrospective \+ weekly stats\):/);
  assert.match(capturedScriptPrompt, /\[Self-Improvement Cycle #1\]/);
});
