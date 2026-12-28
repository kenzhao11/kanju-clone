import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const iosPath = path.join(repoRoot, 'ios/ZhuijuAI/AppBootstrap.js');
const androidPath = path.join(repoRoot, 'android/app/src/phone/assets/app-bootstrap.js');

test('android bootstrap in sync with iOS (sync script --check)', () => {
  const out = execFileSync('node', ['scripts/sync-android-bootstrap.mjs', '--check'], { cwd: repoRoot, encoding: 'utf8' });
  assert.match(out, /in sync/);
});

test('android bootstrap carries no verified gate but keeps android deltas', async () => {
  const android = await readFile(androidPath, 'utf8');
  const ios = await readFile(iosPath, 'utf8');
  assert.ok(!android.includes('data.verified !== true'), 'android bootstrap still gates on verified');
  assert.ok(android.includes('probeTentativeUrl'), 'tentative probe from iOS missing');
  assert.ok(android.includes('__zhuijuAndroidHost'), 'android host delta missing');
  assert.ok(android.includes("action:'downloadBatch'") || android.includes('action: \'downloadBatch\'') || android.includes('downloadBatch'), 'android native batch path missing');
  // iOS 正本不得被安卓补丁污染：安卓专有符号只允许出现在安卓副本
  assert.ok(!ios.includes('__zhuijuAndroidHost'), 'iOS source must stay platform-clean');
});

test('Android bootstrap adds cast keepalive exactly once without editing iOS source', async () => {
  const android = await readFile(androidPath, 'utf8');
  const ios = await readFile(iosPath, 'utf8');
  const occurrences = android.match(/function reportPlaybackActive\(\)/g) || [];
  assert.equal(occurrences.length, 1, 'Android cast keepalive must appear exactly once');
  assert.ok(!ios.includes('function reportPlaybackActive()'), 'cast keepalive belongs to the Android patch');
});

test('Android bootstrap is valid JavaScript with the cast keepalive patch', async () => {
  const android = await readFile(androidPath, 'utf8');
  execFileSync('node', ['--check', androidPath], { encoding: 'utf8' });
  assert.ok(android.includes('if (video && !window.__zhuijuMirroring && !video.webkitDisplayingFullscreen'));
  assert.equal((android.match(/document\.addEventListener\('visibilitychange'/g) || []).length, 3);
  assert.equal((android.match(/function reportPlaybackActive\(\)/g) || []).length, 1);
});
