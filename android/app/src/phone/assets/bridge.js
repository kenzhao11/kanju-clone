/* Android's origin-aware bridge adapter. The native message object is exposed only
 * for the trusted HTTPS origin; native code still checks sourceOrigin/isMainFrame
 * for every message. This file only mirrors the iOS message-handler shape. */
(function () {
  'use strict';
  window.__zhuijuAndroidHost = true;
  /* Only these operations exist in the Phone Activity. Hide download/library affordances
     in the copied iOS bootstrap and reject unsupported posts even if a caller bypasses UI. */
  window.__zhuijuAndroidNativeActions = Object.freeze({ playerFullscreen: true });
  if (window.top !== window || !window.NativeBridge) return;
  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.iosPlayer = {
    postMessage: function (payload) {
      try {
        if (!payload || payload.action !== 'playerFullscreen' || typeof payload.on !== 'boolean') return;
        window.NativeBridge.postMessage(JSON.stringify(payload));
      } catch (error) { }
    }
  };
}());
