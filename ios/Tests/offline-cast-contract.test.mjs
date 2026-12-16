import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const offline = await readFile(new URL('../ZhuijuAI/OfflinePlayerViewController.swift', import.meta.url), 'utf8');
const controller = await readFile(new URL('../ZhuijuAI/DLNACastController.swift', import.meta.url), 'utf8');
const protocol = await readFile(new URL('../ZhuijuAI/DLNAProtocol.swift', import.meta.url), 'utf8');
const sheet = await readFile(new URL('../ZhuijuAI/OfflineCastSheetViewController.swift', import.meta.url), 'utf8').catch(() => '');
const info = await readFile(new URL('../ZhuijuAI/Info.plist', import.meta.url), 'utf8');

test('offline player has a cast button and starts local DLNA casting with the LAN file server', () => {
  assert.match(offline, /offlineCastButton/);
  assert.match(offline, /CastHTTPServer\(fileURL:/);
  assert.match(offline, /SetAVTransportURI|cast\(device:/);
  assert.match(offline, /定位网络|本地网络/);
});

test('discovery is unicast SSDP over the subnet plus Bonjour supplement, not multicast reliance', () => {
  assert.match(protocol, /unicastSearchRequest/);
  assert.match(protocol, /subnetAddresses/);
  assert.match(controller, /SOCK_DGRAM|NWConnection\(to:.*1900/);
  assert.match(controller, /NWBrowser/);
  assert.match(controller, /_airplay\._tcp/);
  assert.match(controller, /_raop\._tcp/);
  assert.match(controller, /\[CastDiscovery\]/, 'real-device log line proving unicast responses');
  assert.doesNotMatch(controller, /NWMulticastGroup/, 'side-loaded builds cannot rely on multicast entitlement');
});

test('offline cast sheet lists AirPlay picker, discovered names and manual IP at the bottom', () => {
  assert.match(sheet, /AVRoutePickerView/);
  assert.match(sheet, /offlineCastManualIPField/);
  assert.match(sheet, /friendlyName|device\.name/);
  assert.match(info, /_raop\._tcp/);
  assert.match(info, /NSLocalNetworkUsageDescription/);
});

test('cast failures give Chinese guidance to reopen local network in Settings', () => {
  assert.match(offline + sheet + controller, /设置 > 阿噗影视 > 本地网络/);
});
