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

test('both App bootstraps use the same movie-only download routing and visible control host', async () => {
  const android = await readFile(androidPath, 'utf8');
  const ios = await readFile(iosPath, 'utf8');
  for (const source of [ios, android]) {
    assert.match(source, /function isMovieDownload()[\s\S]{0,180}getAttribute\('data-cat'\) === 'movie'/);
    const movieRouting = source.slice(source.indexOf('function openMovieDownload()'), source.indexOf('function epNodes()', source.indexOf('function openMovieDownload()')));
    assert.ok(movieRouting.includes('if (nodes.length === 1) startEpisodeDownload'));
    const mount = source.slice(source.indexOf('function mountMovieDownload()'), source.indexOf('function scheduleStripCentering()', source.indexOf('function mountMovieDownload()')));
    assert.ok(mount.includes("querySelector('#plCtrl .pl-btns-r')"));
    assert.ok(source.includes("addEventListener('play', mountMovieDownload, true)"));
  }
});

test('Android movie download reuses episode queue deduplication', async () => {
  const android = await readFile(androidPath, 'utf8');
  const startEpisode = android.slice(android.indexOf('function startEpisodeDownload(key)'), android.indexOf('function dlRowKeyOf', android.indexOf('function startEpisodeDownload(key)')));
  assert.match(startEpisode, /existing.status === 'queued' || existing.status === 'running' || existing.status === 'resolving'/);
  assert.ok(startEpisode.includes('startBatch([nodes[i]])'));
});

test('both App bootstraps only mount the movie control after playback starts', async () => {
  const android = await readFile(androidPath, 'utf8');
  const ios = await readFile(iosPath, 'utf8');
  for (const source of [ios, android]) {
    const prepareStart = source.indexOf('function prepareLayout()');
    const prepareEnd = source.indexOf("document.addEventListener('play', mountMovieDownload", prepareStart);
    const prepare = source.slice(prepareStart, prepareEnd);
    assert.ok(!prepare.includes("mountMovieDownload();"), 'prepareLayout must not mount before playback');
    assert.ok(source.includes("addEventListener('play', mountMovieDownload, true)"));
    assert.ok(!source.includes('setTimeout(mountMovieDownload,'), 'movie control is mounted by playback only');
  }
});
test('both App bootstraps mount the player download control for series as well as movies', async () => {
  const android = await readFile(androidPath, 'utf8');
  const ios = await readFile(iosPath, 'utf8');
  for (const source of [ios, android]) {
    const mount = source.slice(source.indexOf('function mountMovieDownload()'), source.indexOf('function scheduleStripCentering()', source.indexOf('function mountMovieDownload()')));
    assert.ok(!mount.includes("if (!isMovieDownload()"), 'mount must not bail out for series');
    assert.ok(mount.includes("isMovieDownload() ? \"下载电影\" : \"下载剧集\""), 'series button must be labelled as series download');
    assert.ok(mount.includes("button.setAttribute('data-pw-act', 'dl')"));
  }
});

test('both App bootstraps release the detail guard and mark the current episode for series downloads', async () => {
  const android = await readFile(androidPath, 'utf8');
  const ios = await readFile(iosPath, 'utf8');
  for (const source of [ios, android]) {
    const trigger = source.slice(source.indexOf('    if (downloadTrigger) {'), source.indexOf('var preferenceControl', source.indexOf('    if (downloadTrigger) {')));
    assert.ok(trigger.includes('releaseDownloadGuard();'), 'series download must release the guard too');
    assert.ok(trigger.includes('openDownloadPage();'));
    assert.ok(source.includes('function releaseDownloadGuard()'));
    const sync = source.slice(source.indexOf('function syncDownloadPage()'), source.indexOf('function installMineAndCastUI()'));
    assert.ok(sync.includes("currentMark.textContent = '正在播'"), 'current episode must be marked in the grid');
    assert.ok(sync.includes("(isCurrentEp ? ' cur' : '')"));
    assert.ok(sync.includes('isCurrentEp = !isMovieDownload()'), 'series only: movie versions are not episodes');
  }
});

test('both App bootstraps treat missing data-cat as a series', async () => {
  const android = await readFile(androidPath, 'utf8');
  const ios = await readFile(iosPath, 'utf8');
  for (const source of [ios, android]) {
    assert.match(source, /function isMovieDownload\(\)[\s\S]{0,180}getAttribute\('data-cat'\) === 'movie'/);
    const trigger = source.slice(source.indexOf('    if (downloadTrigger) {'), source.indexOf('var preferenceControl', source.indexOf('    if (downloadTrigger) {')));
    assert.ok(trigger.includes('if (isMovieDownload()) openMovieDownload();'));
    assert.ok(trigger.includes('openDownloadPage();'), 'non-movie (incl. missing data-cat) opens the series grid');
  }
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
