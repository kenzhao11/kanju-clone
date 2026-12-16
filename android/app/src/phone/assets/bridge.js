/* Android's origin-aware bridge adapter. The native message object is exposed only
 * for the trusted HTTPS origin; native code still checks sourceOrigin/isMainFrame
 * for every message. This file only mirrors the iOS message-handler shape. */
(function () {
  'use strict';
  window.__zhuijuAndroidHost = true;
  /* Only these operations exist in the Phone Activity. Hide download/library affordances
     in the copied iOS bootstrap and reject unsupported posts even if a caller bypasses UI. */
  window.__zhuijuAndroidNativeActions = Object.freeze({ playerFullscreen: true, playbackActive: true, downloadBatch: true, downloadSync: true, downloadControl: true, deleteDownload: true, myDownloads: true, playLocal: true, openInOtherPlayer: true, castOnline: true, openBatterySettings: true });
  if (window.top !== window || !window.NativeBridge) return;
  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.iosPlayer = {
    postMessage: function (payload) {
      try {
        if (!payload || typeof payload !== 'object') return;
        var action = payload.action;
        var downloadAllowed = action === 'playbackActive' && typeof payload.playing === 'boolean'
          || action === 'downloadBatch' && Array.isArray(payload.items) && payload.items.length > 0 && payload.items.length <= 100
          || action === 'offlineSpeed' && [0.5,0.75,1,1.25,1.5,1.75,2,2.5,3].indexOf(payload.speed) >= 0
          || action === 'downloadSync'
          || action === 'myDownloads'
          || action === 'openBatterySettings'
          || action === 'downloadControl' && typeof payload.id === 'string' && ['pause','resume','retry','cancel'].indexOf(payload.command) >= 0
          || action === 'deleteDownload' && typeof payload.id === 'string'
          || action === 'playLocal' && typeof payload.path === 'string' && payload.path.length > 0
          || action === 'openInOtherPlayer' && typeof payload.path === 'string' && payload.path.length > 0
          || (action === 'castOnline' && typeof payload.url === 'string' && payload.url.length > 0 && (payload.kind === 'hls' || payload.kind === 'mp4'));
        if (!payload || payload.action !== 'playerFullscreen' && !downloadAllowed) return;
        if (action === 'playerFullscreen' && typeof payload.on !== 'boolean') return;
        if (action === 'downloadSync') {
          payload = Object.assign({}, payload, {speed:Number(localStorage.getItem('kj-speed') || '1')});
        }
        window.NativeBridge.postMessage(JSON.stringify(payload));
      } catch (error) { }
    }
  };
  var steps = [0.5,0.75,1,1.25,1.5,1.75,2,2.5,3];
  var applying = false;
  function remember(value) {
    var speed = Number(value);
    if (!applying && steps.indexOf(speed) >= 0) window.NativeBridge.postMessage(JSON.stringify({action:'offlineSpeed',speed:speed}));
  }
  window.__zhuijuOfflineSpeed = function (value) {
    var speed = Number(value);
    if (steps.indexOf(speed) < 0) return;
    applying = true;
    try {
      localStorage.setItem('kj-speed', String(speed));
      var media = document.getElementById('video');
      if (media) media.playbackRate = speed;
      var setting = document.getElementById('iosSettingSpeed');
      if (setting) setting.value = String(speed);
    } finally { applying = false; }
  };
  var setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    setItem.call(this, key, value);
    if (this === window.localStorage && key === 'kj-speed') remember(value);
  };
  document.addEventListener('DOMContentLoaded', function () {
    window.webkit.messageHandlers.iosPlayer.postMessage({action:'downloadSync'});
  });
}());
