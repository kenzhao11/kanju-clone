import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const offline = await readFile(new URL('../ZhuijuAI/OfflinePlayerViewController.swift', import.meta.url), 'utf8');
const controller = await readFile(new URL('../ZhuijuAI/DLNACastController.swift', import.meta.url), 'utf8');
const protocol = await readFile(new URL('../ZhuijuAI/DLNAProtocol.swift', import.meta.url), 'utf8');
const server = await readFile(new URL('../ZhuijuAI/CastHTTPServer.swift', import.meta.url), 'utf8');
const info = await readFile(new URL('../ZhuijuAI/Info.plist', import.meta.url), 'utf8');
const projectYml = await readFile(new URL('../project.yml', import.meta.url), 'utf8');
const workflow = await readFile(new URL('../../.github/workflows/ios-ipa-only.yml', import.meta.url), 'utf8');
const webview = await readFile(new URL('../ZhuijuAI/WebViewController.swift', import.meta.url), 'utf8');

test('DLNA cast keepalive disables the idle timer while casting and restores it on stop', () => {
  assert.match(offline, /isIdleTimerDisabled\s*=\s*true/, 'casting must disable idle timer');
  assert.match(offline, /isIdleTimerDisabled\s*=\s*false/, 'stopping cast must restore idle timer');
});

test('keepalive detaches the local player from its layer and keeps a silent audio loop playing', () => {
  assert.match(offline, /playerLayer\.player\s*=\s*nil/, 'player must detach from layer so backgrounding does not pause it');
  assert.match(offline, /playerLayer\.player\s*=\s*player/, 'player must reattach when keepalive ends');
  assert.match(offline, /CastKeepAliveAudio/, 'silent loop audio source for background keepalive');
  assert.match(info, /<string>audio<\/string>/, 'UIBackgroundModes audio must stay declared');
});

test('leaving the player page does not stop an active DLNA cast', () => {
  assert.doesNotMatch(offline, /override func viewDidDisappear\(_ animated: Bool\) \{\s*stopCastingServices\(\)/, 'viewDidDisappear must not unconditionally stop casting');
  assert.match(offline, /castKeepAliveActive/, 'disappear path branches on the active keepalive session');
});

test('cast server counts requests and logs heartbeat proof while casting', () => {
  assert.match(server, /servedRequestCount/, 'server must count served range requests for log proof');
  assert.match(offline, /\[OfflineCast\] keepalive/, 'heartbeat log line proves the server answers after minutes locked');
});

test('receiver-side stop closes the cast session after debounced STOPPED polls', () => {
  assert.match(protocol, /func transportState\(/, 'protocol must parse CurrentTransportState');
  assert.match(controller, /onRemoteStopped/, 'controller must report receiver stop');
  assert.match(offline, /onRemoteStopped/, 'player must end keepalive when the receiver stops');
});

test('receiver-side stop monitoring is scoped to offline cast sessions only', () => {
  assert.match(controller, /monitorsRemoteStop/, 'controller must gate remote-stop polling behind a flag');
  assert.match(controller, /guard monitorsRemoteStop/, 'pollPosition must not poll transport state for online sessions');
  assert.match(offline, /monitorsRemoteStop:\s*true/, 'offline cast must opt in to remote-stop monitoring');
  assert.doesNotMatch(webview, /monitorsRemoteStop/, 'online cast must not opt in to remote-stop monitoring');
});

test('version is 0.1.22 build38 in project and package workflow', () => {
  assert.match(projectYml, /CURRENT_PROJECT_VERSION: "38"/);
  assert.match(workflow, /test "\$BUILD" = "38"/);
});
