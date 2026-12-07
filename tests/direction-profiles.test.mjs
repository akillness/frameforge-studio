import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDirectionProfile, cameraMotionFilter, deriveTimedCaptions, profileFor } from '../public/direction-profiles.js';
import { sceneDirection } from '../server/validation.mjs';

const episode = {
  id: 'episode-1', version: 7, title: 'Working title', format: '9:16',
  music: { assetUrl: '/api/uploads/music.wav', start: 3, trimStart: 1, volume: 0.4, source: { origin: 'own' } },
  scenes: [
    { id: 'hook-id', title: 'Hook', text: '첫 문장. 둘째 문장.', duration: 5, background: '#123456', kind: 'title', layout: 'center', source: { url: 'https://source.example/a', license: 'CC BY' }, audioUrl: '/api/uploads/voice.wav', audioSource: { origin: 'own' }, audioVolume: 0.8 },
    { id: 'body-id', title: 'Body', text: 'Body text stays exact.', duration: 8, background: '#654321', kind: 'image', assetUrl: '/api/uploads/01234567-89ab-cdef-0123-456789abcdef.png', source: { url: 'https://source.example/b' }, captions: [{ start: 1.25, end: 3.5, text: 'Existing cue' }], slots: [{ id: 'slot-1', role: 'image-gen', assetUrl: '/api/uploads/01234567-89ab-cdef-0123-456789abcdef.png' }] },
    { id: 'close-id', title: 'Close', text: 'Closing line.', duration: 4, background: '#abcdef', kind: 'title', layout: 'lower-third' },
  ],
};

test('direction profile changes only per-scene direction and missing timed captions', () => {
  const before = structuredClone(episode);
  const applied = applyDirectionProfile(episode, 'verified-news');
  assert.deepEqual(episode, before, 'applying is non-mutating');
  assert.equal(applied.id, episode.id);
  assert.equal(applied.version, episode.version);
  assert.deepEqual(applied.music, episode.music);
  assert.deepEqual(applied.scenes.map(scene => scene.id), episode.scenes.map(scene => scene.id));
  assert.deepEqual(applied.scenes[1].captions, episode.scenes[1].captions, 'existing caption text and timecodes remain exact');
  for (let i = 0; i < episode.scenes.length; i++) {
    for (const key of ['title', 'text', 'duration', 'background', 'kind', 'layout', 'assetUrl', 'source', 'audioUrl', 'audioSource', 'audioVolume', 'slots']) {
      assert.deepEqual(applied.scenes[i][key], episode.scenes[i][key], `${episode.scenes[i].id}.${key} is preserved`);
    }
  }
  assert.equal(applied.scenes[0].direction.profileId, 'verified-news');
  assert.equal(applied.scenes[0].direction.stage, 'hook');
  assert.equal(applied.scenes[1].direction.stage, 'fact');
  assert.equal(applied.scenes[2].direction.stage, 'close');
  assert.ok(applied.scenes[0].captions.length > 1, 'text-only scenes get timed reveal cues when none existed');
  assert.equal(applied.scenes[0].text, episode.scenes[0].text, 'authored scene text is not split or replaced');
});

test('timed captions partition the scene duration and preserve the authored words', () => {
  const cues = deriveTimedCaptions('One sentence. Another sentence!', 6);
  assert.deepEqual(cues.map(({ start, end }) => [start, end]), [[0, 2.6], [2.6, 6]]);
  assert.equal(cues.map(cue => cue.text).join(' '), 'One sentence. Another sentence!');
  assert.deepEqual(deriveTimedCaptions('', 6), []);
});

test('profile catalog distinguishes news from interpretive psychology and declares media limits', () => {
  const news = profileFor('verified-news');
  const psychology = profileFor('psychology-insight');
  assert.notEqual(news.genre, psychology.genre);
  assert.match(news.policy, /출처|원문/);
  assert.match(psychology.policy, /진단|근거/);
  assert.match(news.audioPolicy, /자동|권리/);
  assert.match(psychology.audioPolicy, /자동|권리/);
});

test('FFmpeg motion filter is absent by default and bounded for an applied profile', () => {
  assert.equal(cameraMotionFilter('none', 1080, 1920, 10), '');
  const filter = cameraMotionFilter('pan-left', 1080, 1920, 10);
  assert.match(filter, /zoompan=/);
  assert.match(filter, /s=1080x1920/);
  assert.match(filter, /fps=30/);
  assert.doesNotMatch(filter, /NaN|Infinity|;|\[/);
});


test('channel-specific reenactment and lyrical-drama profiles apply and validate their scene directions', () => {
  const profiles = [
    { id: 'jelly-family-reenactment', channel: '쩰리꾸미', stage: 'reenactment', motion: 'pan-left' },
    { id: 'unfinished-wish-lyrical-drama', channel: '미완성 소원 보관소', stage: 'afterglow', motion: 'zoom-out' },
  ];
  const scenes = Array.from({ length: 6 }, (_, index) => ({
    id: `synthetic-scene-${index + 1}`, title: `Synthetic scene ${index + 1}`,
    text: `Fixture-only story line ${index + 1}; not a real person or event.`,
    duration: 4, background: '#18324a', kind: 'title', layout: 'center',
  }));

  for (const expected of profiles) {
    const profile = profileFor(expected.id);
    assert.ok(profile, `${expected.id} is listed`);
    assert.ok(profile.label.includes(expected.channel), 'the profile is explicitly associated with its channel');
    const applied = applyDirectionProfile({ id: 'synthetic-episode', scenes }, expected.id);
    const direction = applied.scenes.find(scene => scene.direction.stage === expected.stage)?.direction;
    assert.ok(direction, `${expected.id} includes its characteristic ${expected.stage} stage`);
    assert.equal(direction.profileId, expected.id);
    assert.equal(direction.cameraMove, expected.motion);
    assert.equal(sceneDirection(direction).profileId, expected.id, 'server accepts the persisted profile ID');
    assert.equal(sceneDirection(direction).stage, expected.stage, 'server accepts the profile-specific stage');
    assert.equal(sceneDirection(direction).cameraMove, expected.motion);
  }

  const family = profileFor('jelly-family-reenactment');
  const drama = profileFor('unfinished-wish-lyrical-drama');
  assert.match(family.policy, /허구|재연/);
  assert.match(family.policy, /미성년|개인정보|식별/);
  assert.match(family.audioPolicy, /권리|동의/);
  assert.match(drama.policy, /허구|사실/);
  assert.match(drama.policy, /기억|여운/);
  assert.match(drama.audioPolicy, /권리|동의/);
});
