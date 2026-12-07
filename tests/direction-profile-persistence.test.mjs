import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';
import { applyDirectionProfile } from '../public/direction-profiles.js';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'frameforge-direction-'));
  const server = createApp({ dataDir, loginToken: '', publicOrigin: '', integrations: { integrationStatus: async () => ({}), runAgent: async () => { throw new Error('unused'); }, fetchTrends: async () => ({ trends: [], sources: [] }) } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dataDir, { recursive: true, force: true }); });
  const request = (url, method = 'GET', body) => fetch(base + url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const raw = (url, method, body, contentType = 'application/octet-stream') => fetch(base + url, { method, headers: { 'Content-Type': contentType }, body });
  return { request, raw };
}

test('direction UI assets are served and applying a profile persists only direction while preserving episode data', async t => {
  const f = await fixture(t);
  const app = await (await f.request('/app.js')).text();
  const profileModule = await (await f.request('/direction-profiles.js')).text();
  const css = await (await f.request('/styles.css')).text();
  assert.match(app, /applyDirectionProfile/);
  assert.match(app, /direction-profile/);
  assert.match(profileModule, /verified-news/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /ff-camera-zoom-in/);

  const state = await (await f.request('/api/state')).json();
  const createdResponse = await f.request('/api/episodes', 'POST', { channelId: state.channels[0].id, title: 'Synthetic profile fixture', topic: 'Test-only placeholder; no real article or claim' });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  const seed = structuredClone(created.scenes[0]);
  seed.text = 'Synthetic fixture text. This sentence contains no real article or factual claim.';
  seed.duration = 5;
  const uploadResponse = await f.raw('/api/uploads?name=fixture.png', 'POST', Buffer.from('isolated fixture image'), 'image/png');
  assert.equal(uploadResponse.status, 201);
  const upload = await uploadResponse.json();
  const rightsResponse = await f.request(`/api/uploads/${upload.id}/rights`, 'POST', { origin: 'third-party', sha256: upload.sha256, sourceUrl: 'https://example.invalid/official-release', licenseId: 'fixture-only', attribution: 'Fixture source, not a real citation' });
  assert.equal(rightsResponse.status, 201);
  const rights = await rightsResponse.json();
  seed.kind = 'image';
  seed.assetUrl = upload.url;
  seed.source = { origin: rights.origin, useAs: 'illustration', sha256: rights.sha256, sourceUrl: rights.sourceUrl, licenseId: rights.licenseId, attribution: rights.attribution, retrievedAt: rights.retrievedAt };
  seed.audioSource = { origin: 'own', useAs: 'illustration', attribution: 'Synthetic voice metadata fixture' };
  seed.audioVolume = 0.37;
  seed.captions = [{ start: 0.75, end: 2.5, text: 'Synthetic timed caption fixture' }];
  const seededResponse = await f.request(`/api/episodes/${created.id}`, 'PUT', { expectedVersion: created.version, scenes: [seed] });
  if (seededResponse.status !== 200) throw new Error(`seed status ${seededResponse.status}: ${await seededResponse.text()}`);
  const seeded = await seededResponse.json();
  const protectedSnapshot = structuredClone(seeded);
  const profiled = applyDirectionProfile(seeded, 'verified-news');
  const savedResponse = await f.request(`/api/episodes/${created.id}`, 'PUT', { expectedVersion: seeded.version, scenes: profiled.scenes });
  assert.equal(savedResponse.status, 200);
  const saved = await savedResponse.json();
  const rereadState = await (await f.request('/api/state')).json();
  const reread = rereadState.episodes.find(item => item.id === created.id);
  assert.ok(reread);
  assert.equal(reread.version, seeded.version + 1);
  assert.equal(reread.scenes[0].id, protectedSnapshot.scenes[0].id);
  for (const key of ['title', 'text', 'duration', 'background', 'kind', 'layout', 'source', 'audioSource', 'audioVolume', 'captions']) {
    assert.deepEqual(reread.scenes[0][key], protectedSnapshot.scenes[0][key], `${key} must be preserved`);
  }
  assert.deepEqual(reread.music, protectedSnapshot.music);
  assert.equal(reread.scenes[0].direction.profileId, 'verified-news');
  assert.equal(reread.scenes[0].direction.stage, 'hook');
  assert.equal(reread.scenes[0].captions[0].text, 'Synthetic timed caption fixture');
  assert.deepEqual(saved.scenes[0].captions, protectedSnapshot.scenes[0].captions);
});
