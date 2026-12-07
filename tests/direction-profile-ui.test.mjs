import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from '../server/store.mjs';
import { createApp } from '../server/app.mjs';

const playwrightPath = process.env.PLATFORM_PLAYWRIGHT_MODULE || 'C:/Users/bangg/source/repos/frameforge-studio/node_modules/playwright/index.mjs';
const { chromium } = await import(pathToFileURL(playwrightPath).href);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=', 'base64');

function wavFixture() {
  const sampleRate = 8000;
  const sampleCount = 800;
  const bytes = Buffer.alloc(44 + sampleCount * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8);
  bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(sampleCount * 2, 40);
  return bytes;
}

async function addUpload(store, dataDir, { id, filename, bytes, type, kind, at }) {
  await writeFile(join(dataDir, 'uploads', filename), bytes);
  const upload = { id, filename, name: filename, url: `/api/uploads/${filename}`, type, kind, size: bytes.length, sha256: sha256(bytes), createdAt: at, updatedAt: at };
  store.save('uploads', upload);
  return upload;
}

async function waitForEpisodeVersion(base, episodeId, version, page) {
  const deadline = Date.now() + 10000;
  let observed;
  while (Date.now() < deadline) {
    const state = await (await fetch(`${base}/api/state`)).json();
    observed = state.episodes.find(item => item.id === episodeId);
    if (observed?.version === version) return observed;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for fixture episode version ${version}; observed ${observed?.version ?? 'missing'}; UI status: ${await page.locator('#toast').textContent()}`);
}

test('browser applies and saves a profile, reloads it, and preserves synthetic audio, source rights, and captions', { timeout: 60000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'frameforge-direction-ui-'));
  await mkdir(join(dataDir, 'uploads'), { recursive: true });
  const store = new Store(dataDir);
  const channel = store.list('channels')[0];
  const at = new Date().toISOString();
  const imageId = '11111111-1111-4111-8111-111111111111';
  const voiceId = '22222222-2222-4222-8222-222222222222';
  const image = await addUpload(store, dataDir, { id: imageId, filename: `${imageId}.png`, bytes: pngBytes, type: 'image/png', kind: 'image', at });
  const voice = await addUpload(store, dataDir, { id: voiceId, filename: `${voiceId}.wav`, bytes: wavFixture(), type: 'audio/wav', kind: 'audio', at });
  const imageRights = { id: 'fixture-image-rights', uploadId: image.id, sha256: image.sha256, origin: 'third-party', retrievedAt: at, acknowledgedAt: at, sourceUrl: 'https://example.invalid/synthetic-fixture', licenseId: 'fixture-only', attribution: 'Synthetic fixture asset; not a real source' };
  const voiceRights = { id: 'fixture-voice-rights', uploadId: voice.id, sha256: voice.sha256, origin: 'own', retrievedAt: at, acknowledgedAt: at };
  store.save('mediaRights', imageRights); store.save('mediaRights', voiceRights);
  const scenes = ['hook', 'fact', 'close'].map((stage, index) => ({
    id: `fixture-scene-${stage}`, title: `Synthetic ${stage} card`, text: `Placeholder text for scene ${index + 1}; no real article or factual claim.`, duration: 4,
    background: '#18324a', kind: 'image', layout: 'center', assetUrl: image.url,
    source: { origin: imageRights.origin, sha256: imageRights.sha256, retrievedAt: imageRights.retrievedAt, sourceUrl: imageRights.sourceUrl, licenseId: imageRights.licenseId, attribution: imageRights.attribution, useAs: 'illustration' },
    audioUrl: voice.url, audioSource: { origin: voiceRights.origin, sha256: voiceRights.sha256, retrievedAt: voiceRights.retrievedAt, useAs: 'illustration' }, audioVolume: 0.37,
    slots: [
      { id: `fixture-headline-${index}`, name: 'Synthetic headline', role: 'text-overlay', dataBinding: 'custom', x: 8, y: 20, w: 84, h: 28, zIndex: 1, text: `Fixture headline ${index + 1}`, style: { fontSize: 36, backgroundColor: '#18324a', textColor: '#ffffff', opacity: 0.85 } },
      { id: `fixture-source-${index}`, name: 'Synthetic source credit', role: 'text-overlay', dataBinding: 'custom', x: 8, y: 75, w: 84, h: 12, zIndex: 2, text: 'Credit: example.invalid fixture only', style: { fontSize: 16, backgroundColor: '#18324a', textColor: '#ffffff', opacity: 0.85 } },
      { id: `fixture-subtitle-${index}`, name: 'Subtitle', role: 'subtitle-layer', dataBinding: 'custom', x: 8, y: 82, w: 84, h: 10, zIndex: 3, style: { fontSize: 18, backgroundColor: '#18324a', textColor: '#ffffff', opacity: 0.85 } },
    ],
    captions: [{ start: 0.5, end: 1.75, text: `Synthetic timed caption ${index + 1}` }],
  }));
  const original = store.create('episodes', { id: 'ui-direction-fixture', channelId: channel.id, title: 'Synthetic direction fixture', topic: 'Test-only placeholder; no real article or claim', category: 'information', status: 'draft', format: '9:16', version: 4, scenes, music: null, notes: 'Synthetic fixture only' });
  store.close();

  const server = createApp({ dataDir, loginToken: '', publicOrigin: '', integrations: { integrationStatus: async () => ({}), runAgent: async () => { throw new Error('unused'); }, fetchTrends: async () => ({ trends: [], sources: [] }) } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  t.after(async () => {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('#project-episode').waitFor({ state: 'visible' });
  await page.locator('#project-episode').selectOption(original.id);
  await page.locator('[data-action="open-scene-editor"]').click();
  await page.locator('#project-scene-dialog').waitFor({ state: 'visible' });
  await page.locator('#project-scene-dialog [data-action="view"][data-view="templates"]').click();
  await page.locator('#project-tool-dialog').waitFor({ state: 'visible' });
  const apply = page.locator('[data-action="apply-direction-profile"][data-profile-id="verified-news"]');
  await apply.waitFor({ state: 'visible' });
  assert.equal(await apply.isEnabled(), true);
  await apply.click();
  await page.locator('#toast').filter({ hasText: '연출 프로필을 현재 초안에 적용했습니다' }).waitFor({ state: 'visible' });

  await page.locator('#project-tool-dialog [data-action="close-project-tool"]').click();
  await page.locator('[data-action="open-scene-editor"]').click();
  const dialog = page.locator('#project-scene-dialog');
  await dialog.waitFor({ state: 'visible' });
  await dialog.locator('[data-action="save"]').click();
  const saved = await waitForEpisodeVersion(base, original.id, 5, page);
  assert.equal(await dialog.locator('#preview').getAttribute('data-camera-motion'), 'zoom-in');

  const first = original.scenes[0];
  const persisted = saved.scenes[0];
  assert.equal(persisted.id, first.id);
  assert.equal(persisted.text, first.text);
  assert.deepEqual(persisted.captions, first.captions);
  assert.equal(persisted.audioUrl, first.audioUrl);
  assert.deepEqual(persisted.audioSource, first.audioSource);
  assert.equal(persisted.audioVolume, first.audioVolume);
  assert.equal(persisted.assetUrl, first.assetUrl);
  assert.deepEqual(persisted.source, first.source);
  assert.deepEqual(persisted.slots, first.slots);
  assert.equal(persisted.direction.profileId, 'verified-news');
  assert.equal(persisted.direction.cameraMove, 'zoom-in');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#project-episode').waitFor({ state: 'visible' });
  await page.locator('#project-episode').selectOption(original.id);
  await page.locator('[data-action="open-scene-editor"]').click();
  await page.locator('#project-scene-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#preview').getAttribute('data-camera-motion'), 'zoom-in');
  if (process.env.FRAMEFORGE_UI_PROOF_PATH) await page.screenshot({ path: process.env.FRAMEFORGE_UI_PROOF_PATH, fullPage: true });
  const rereadState = await (await fetch(`${base}/api/state`)).json();
  const reread = rereadState.episodes.find(item => item.id === original.id);
  assert.ok(reread);
  assert.equal(reread.version, 5);
  assert.deepEqual(reread.scenes.map(scene => scene.id), original.scenes.map(scene => scene.id));
  for (let i = 0; i < original.scenes.length; i++) {
    const before = original.scenes[i], after = reread.scenes[i];
    for (const key of ['text', 'captions', 'audioUrl', 'audioSource', 'audioVolume', 'assetUrl', 'source', 'slots']) assert.deepEqual(after[key], before[key], `scene ${before.id}.${key} must survive profile application and page reload`);
    assert.equal(after.direction.profileId, 'verified-news');
  }
  const rightsAfter = await Promise.all([image, voice].map(async upload => (await fetch(`${base}/api/uploads/${upload.id}/rights`)).json()));
  assert.deepEqual(rightsAfter, [[imageRights], [voiceRights]]);
  const fixtureHashes = await Promise.all([image, voice].map(async upload => sha256(await readFile(join(dataDir, 'uploads', upload.filename)))));
  assert.deepEqual(fixtureHashes, [image.sha256, voice.sha256]);

  const addedProfiles = [
    { id: 'jelly-family-reenactment', channel: '쩰리꾸미' },
    { id: 'unfinished-wish-lyrical-drama', channel: '미완성 소원 보관소' },
  ];
  let expectedVersion = reread.version;
  for (const profile of addedProfiles) {
    await page.locator('#project-scene-dialog [data-action="view"][data-view="templates"]').click();
    await page.locator('#project-tool-dialog').waitFor({ state: 'visible' });
    const profileButton = page.locator(`[data-action="apply-direction-profile"][data-profile-id="${profile.id}"]`);
    await profileButton.waitFor({ state: 'visible' });
    assert.equal(await profileButton.isEnabled(), true, `${profile.channel} profile is selectable in the synthetic project`);
    await profileButton.click();
    await page.locator('#toast').filter({ hasText: '연출 프로필을 현재 초안에 적용했습니다' }).waitFor({ state: 'visible' });

    await page.locator('#project-tool-dialog [data-action="close-project-tool"]').click();
    await page.locator('[data-action="open-scene-editor"]').click();
    const currentDialog = page.locator('#project-scene-dialog');
    await currentDialog.waitFor({ state: 'visible' });
    await currentDialog.locator('[data-action="save"]').click();
    expectedVersion++;
    const savedProfile = await waitForEpisodeVersion(base, original.id, expectedVersion, page);
    assert.ok(savedProfile.scenes.every(scene => scene.direction?.profileId === profile.id), `${profile.channel} profile is saved on every synthetic scene`);
    assert.deepEqual(savedProfile.scenes.map(scene => scene.id), original.scenes.map(scene => scene.id));

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#project-episode').waitFor({ state: 'visible' });
    await page.locator('#project-episode').selectOption(original.id);
    await page.locator('[data-action="open-scene-editor"]').click();
    await page.locator('#project-scene-dialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#preview').getAttribute('data-camera-motion'), 'zoom-in');
    const rereadProfileState = await (await fetch(`${base}/api/state`)).json();
    const rereadProfile = rereadProfileState.episodes.find(item => item.id === original.id);
    assert.equal(rereadProfile.version, expectedVersion);
    assert.ok(rereadProfile.scenes.every(scene => scene.direction?.profileId === profile.id), `${profile.channel} profile survives browser reload and API reread`);
  }
});
