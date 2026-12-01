/* Android's origin-aware bridge adapter. The native message object is exposed only
 * for the trusted HTTPS origin; native code still checks sourceOrigin/isMainFrame
 * for every message. This file only mirrors the iOS message-handler shape. */
(function () {
  'use strict';
  window.__zhuijuAndroidHost = true;
  if (window.top !== window || !window.NativeBridge) return;
  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.iosPlayer = {
    postMessage: function (payload) {
      try { window.NativeBridge.postMessage(JSON.stringify(payload)); } catch (error) { }
    }
  };
}());
