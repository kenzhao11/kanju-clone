import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const bootstrap = await readFile(new URL('../ZhuijuAI/AppBootstrap.js', import.meta.url), 'utf8');
const shell = await readFile(new URL('../../src/shell.js', import.meta.url), 'utf8');
const info = await readFile(new URL('../ZhuijuAI/Info.plist', import.meta.url), 'utf8');

test('iOS bootstrap replaces the player danmaku control with cast and disables danmaku', () => {
  assert.match(bootstrap, /data-ios-cast/);
  assert.match(bootstrap, /setAttribute\('aria-label', '投屏'\)/);
  assert.match(bootstrap, /data-ios-danmaku-disabled/);
  assert.match(bootstrap, /#btnDm, #dmBtn/);
});

test('the bottom playlist tab is relabeled My in iOS and keeps its old playlist link', () => {
  assert.match(shell, /label: '片单', href: u\('\/playlists\/'\)/);
  assert.match(bootstrap, /data-ios-mine-tab/);
  assert.match(bootstrap, /postNative\(\{ action: 'myDownloads' \}\)/);
  assert.match(bootstrap, /openDownloadPage\(\)/);
});

test('local network usage is explained and Bonjour types are declared', () => {
  assert.match(info, /NSLocalNetworkUsageDescription/);
  assert.match(info, /_dlna\._tcp/);
  assert.match(info, /_airplay\._tcp/);
});
