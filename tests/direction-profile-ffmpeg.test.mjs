import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderEpisode, buildSceneCompositionPlan } from '../server/render.mjs';
import { applyDirectionProfile } from '../public/direction-profiles.js';

const execFileAsync = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';

async function frame(file, at) {
  const { stdout } = await execFileAsync(ffmpeg, ['-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'format=gray', '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

function difference(a, b, start, end, width, threshold = 12) {
  let changed = 0;
  for (let y = start; y < end; y++) for (let x = 0; x < width; x++) if (Math.abs(a[y * width + x] - b[y * width + x]) > threshold) changed++;
  return changed;
}

test('real FFmpeg static-card camera motion changes the frame while keeping the rendered credit band fixed', { timeout: 120000 }, async t => {
  try { await execFileAsync(ffmpeg, ['-version'], { encoding: 'utf8' }); await execFileAsync(ffprobe, ['-version'], { encoding: 'utf8' }); }
  catch (error) { t.skip(`FFmpeg/ffprobe unavailable: ${error.message}`); return; }
  const dataDir = await mkdtemp(join(tmpdir(), 'frameforge-motion-'));
  await mkdir(join(dataDir, 'exports'), { recursive: true });
  const scene = {
    id: 'static-card', title: 'Static text card', text: 'A verified story changes only after the source is checked.', duration: 3,
    background: '#18324a', kind: 'title', layout: 'center',
    source: { origin: 'third-party', useAs: 'illustration', sourceUrl: 'https://example.invalid/fixture-art', licenseId: 'fixture-only', attribution: 'Fixture Artist' },
    captions: [{ start: 0.2, end: 1.5, text: 'Existing timed caption' }],
    slots: [{ id: 'headline', role: 'text-overlay', x: 8, y: 30, w: 84, h: 22, text: 'NEWS MOTION CHECK', style: { fontSize: 72, backgroundColor: '#18324a', textColor: '#ffffff', opacity: 1 } }],
    direction: { profileId: 'verified-news', stage: 'hook', cameraMove: 'zoom-in' },
  };
  try {
    const plan = buildSceneCompositionPlan(scene, 1080, 1080);
    assert.ok(plan.credits?.contentHeight < 1080, 'fixture has a visible source-credit band');
    const result = await renderEpisode({ id: 'fixture-episode', title: 'Isolated AI news card', format: '1:1', scenes: [scene] }, { dataDir });
    const file = join(dataDir, 'exports', result.filename);
    const probe = JSON.parse((await execFileAsync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file], { encoding: 'utf8' })).stdout);
    const { width, height } = probe.streams[0];
    const early = await frame(file, 0.15), late = await frame(file, 2.7);
    assert.equal(early.length, width * height);
    assert.equal(late.length, width * height);
    const contentChanges = difference(early, late, 0, plan.credits.contentHeight, width);
    assert.ok(contentChanges > 100, `camera motion should visibly change the scene content; changed pixels=${contentChanges}`);
    const creditChanges = difference(early, late, plan.credits.contentHeight, height, width);
    assert.ok(creditChanges < width * (height - plan.credits.contentHeight) * 0.02, `credit band should remain visually fixed; changed pixels=${creditChanges}`);
    assert.match(result.sha256, /^[a-f0-9]{64}$/);

    const newProfiles = [
      { id: 'jelly-family-reenactment', stage: 'reenactment', motion: 'pan-left' },
      { id: 'unfinished-wish-lyrical-drama', stage: 'afterglow', motion: 'zoom-out' },
    ];
    for (const profile of newProfiles) {
      const profileScenes = Array.from({ length: 6 }, (_, index) => ({
        id: `${profile.id}-scene-${index + 1}`, title: `Synthetic scene ${index + 1}`,
        text: `Synthetic fixture only; no real event or person.`, duration: 3,
        background: '#18324a', kind: 'title', layout: 'center',
        source: { origin: 'third-party', useAs: 'illustration', sourceUrl: 'https://example.invalid/fixture-art', licenseId: 'fixture-only', attribution: 'Synthetic fixture asset' },
        slots: [{ id: `headline-${index + 1}`, role: 'text-overlay', x: 8, y: 30, w: 84, h: 22, text: 'SYNTHETIC MOTION CHECK', style: { fontSize: 72, backgroundColor: '#18324a', textColor: '#ffffff', opacity: 1 } }],
      }));
      const profiled = applyDirectionProfile({ scenes: profileScenes }, profile.id);
      const motionScene = profiled.scenes.find(item => item.direction.stage === profile.stage);
      assert.ok(motionScene, `${profile.id} supplies its ${profile.stage} scene`);
      assert.equal(motionScene.direction.cameraMove, profile.motion);
      const motionPlan = buildSceneCompositionPlan(motionScene, 1080, 1080);
      assert.ok(motionPlan.credits?.contentHeight < 1080, `${profile.id} fixture has a visible source-credit band`);
      const motionResult = await renderEpisode({ id: `fixture-${profile.id}`, title: 'Synthetic profile motion', format: '1:1', scenes: [motionScene] }, { dataDir });
      const motionFile = join(dataDir, 'exports', motionResult.filename);
      const motionProbe = JSON.parse((await execFileAsync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', motionFile], { encoding: 'utf8' })).stdout);
      const motionWidth = motionProbe.streams[0].width, motionHeight = motionProbe.streams[0].height;
      const motionEarly = await frame(motionFile, 0.15), motionLate = await frame(motionFile, 2.7);
      assert.equal(motionEarly.length, motionWidth * motionHeight);
      assert.equal(motionLate.length, motionWidth * motionHeight);
      const changed = difference(motionEarly, motionLate, 0, motionPlan.credits.contentHeight, motionWidth);
      assert.ok(changed > 100, `${profile.id} ${profile.motion} must change real FFmpeg frame content; changed pixels=${changed}`);
      const fixedBandChanges = difference(motionEarly, motionLate, motionPlan.credits.contentHeight, motionHeight, motionWidth);
      assert.ok(fixedBandChanges < motionWidth * (motionHeight - motionPlan.credits.contentHeight) * 0.02, `${profile.id} source-credit band remains fixed; changed pixels=${fixedBandChanges}`);
      assert.match(motionResult.sha256, /^[a-f0-9]{64}$/);
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
