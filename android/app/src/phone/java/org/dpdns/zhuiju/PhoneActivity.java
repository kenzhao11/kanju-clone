package org.dpdns.zhuiju;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.window.OnBackInvokedDispatcher;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

public final class PhoneActivity extends Activity {
    private static final String HOME = "https://zhuiju.dpdns.org/";
    private WebView webView;
    private FrameLayout container;
    private View fullscreenView;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private WebChromeClient chromeClient;
    private int previousOrientation;
    private int previousSystemUi;
    private static final String TRUSTED_ORIGIN = "https://zhuiju.dpdns.org";
    private static final String BRIDGE_NAME = "NativeBridge";
    private boolean nativeBridgeEnabled;
    private boolean originAwareBridgeUnsupported;
    private androidx.webkit.ScriptHandler bridgeScriptHandler;
    private boolean playerFullscreenReported;
    private boolean backDispatchPending;
    private long navigationGeneration;

    private static boolean isSupportedNativeAction(String action) {
        return "playerFullscreen".equals(action);
    }

    private static boolean isTrustedBridgeMessage(String origin, boolean mainFrame) {
        if (!mainFrame || origin == null) return false;
        try {
            Uri uri = Uri.parse(origin);
            return "https".equalsIgnoreCase(uri.getScheme())
                    && "zhuiju.dpdns.org".equalsIgnoreCase(uri.getHost())
                    && (uri.getPort() == -1 || uri.getPort() == 443)
                    && uri.getUserInfo() == null && (uri.getPath() == null || uri.getPath().isEmpty())
                    && uri.getQuery() == null && uri.getFragment() == null;
        } catch (RuntimeException ignored) { return false; }
    }

    private void installOriginAwareBridge() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            originAwareBridgeUnsupported = true;
            return;
        }
        try {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                originAwareBridgeUnsupported = true;
                return;
            }
            WebViewCompat.addWebMessageListener(webView, BRIDGE_NAME,
                    java.util.Collections.singleton(TRUSTED_ORIGIN), (view, message, sourceOrigin, isMainFrame, replyProxy) -> {
                        final long generation = navigationGeneration;
                        if (!nativeBridgeEnabled || !isTrustedBridgeMessage(sourceOrigin.toString(), isMainFrame)) return;
                        String json = message.getData();
                        if (json == null || json.length() > 8192) return;
                        final JSONObject payload;
                        try { payload = new JSONObject(json); } catch (Exception ignored) { return; }
                        String action = payload.optString("action", "");
                        if (!isSupportedNativeAction(action) || !payload.has("on")
                                || !(payload.opt("on") instanceof Boolean)) return;
                        webView.post(() -> {
                            String current = webView.getUrl();
                            if (!nativeBridgeEnabled || generation != navigationGeneration || current == null
                                    || !isSite(Uri.parse(current))) return;
                            playerFullscreenReported = payload.optBoolean("on");
                        });
                    });
            String bridgeShim = readBridgeShim();
            if (bridgeShim == null) {
                originAwareBridgeUnsupported = true;
                return;
            }
            bridgeScriptHandler = WebViewCompat.addDocumentStartJavaScript(webView, bridgeShim,
                    java.util.Collections.singleton(TRUSTED_ORIGIN));
            nativeBridgeEnabled = true;
        } catch (RuntimeException unsupported) {
            nativeBridgeEnabled = false;
            originAwareBridgeUnsupported = true;
        }
    }

    private String readBridgeShim() {
        try (InputStream input = getAssets().open("bridge.js")) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[2048];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (bytes.size() + count > 16384) return null;
                bytes.write(buffer, 0, count);
            }
            return bytes.toString("UTF-8");
        } catch (java.io.IOException error) { return null; }
    }

    private void closeBridgeForNavigation() {
        navigationGeneration++;
        nativeBridgeEnabled = false;
    }

    private boolean isSite(Uri uri) {
        return "https".equalsIgnoreCase(uri.getScheme())
                && "zhuiju.dpdns.org".equalsIgnoreCase(uri.getHost())
                && (uri.getPort() == -1 || uri.getPort() == 443)
                && uri.getUserInfo() == null;
    }

    private boolean handleNavigation(Uri uri, boolean mainFrame, boolean userGesture) {
        if (!mainFrame) return false;
        if (isSite(uri)) return false;
        if (userGesture && "https".equalsIgnoreCase(uri.getScheme())) {
            try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (android.content.ActivityNotFoundException ignored) { }
        }
        return true;
    }

    private void hideFullscreen() {
        if (fullscreenView == null) return;
        WebChromeClient.CustomViewCallback callback = fullscreenCallback;
        container.removeView(fullscreenView);
        fullscreenView = null;
        fullscreenCallback = null;
        webView.setVisibility(View.VISIBLE);
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setSystemUiVisibility(previousSystemUi);
        setRequestedOrientation(previousOrientation);
        container.requestApplyInsets();
        if (callback != null) callback.onCustomViewHidden();
    }

    private WebResourceResponse localScript(String name) {
        try {
            return new WebResourceResponse("application/javascript", "UTF-8", getAssets().open(name));
        } catch (java.io.IOException error) { return null; }
    }

    private String bootstrapInjection() {
        String actions = bridgeScriptHandler != null && !originAwareBridgeUnsupported
                ? "{playerFullscreen:true}" : "{}";
        return "<script>window.__zhuijuAndroidHost=true;window.__zhuijuAndroidNativeActions=Object.freeze(" + actions
                + ");</script><script src=\"/__zhuiju_app__/bootstrap.js\"></script>";
    }

    private WebResourceResponse compatiblePage(WebResourceRequest request) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(request.getUrl().toString()).openConnection();
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(20000);
            connection.setInstanceFollowRedirects(false);
            for (Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
                String name = header.getKey();
                if (!name.equalsIgnoreCase("Accept-Encoding") && !name.equalsIgnoreCase("If-None-Match") && !name.equalsIgnoreCase("If-Modified-Since")) {
                    connection.setRequestProperty(name, header.getValue());
                }
            }
            connection.setRequestProperty("Accept-Encoding", "identity");
            String cookies = CookieManager.getInstance().getCookie(HOME);
            if (cookies != null) connection.setRequestProperty("Cookie", cookies);
            int status = connection.getResponseCode();
            String type = connection.getContentType();
            if (status != 200 || type == null || !type.toLowerCase(java.util.Locale.ROOT).contains("text/html")) return null;
            Map<String, String> headers = new HashMap<>();
            for (Map.Entry<String, List<String>> header : connection.getHeaderFields().entrySet()) {
                String name = header.getKey();
                if (name == null || header.getValue() == null) continue;
                if (name.equalsIgnoreCase("Set-Cookie")) {
                    for (String cookie : header.getValue()) CookieManager.getInstance().setCookie(HOME, cookie);
                } else if (!name.equalsIgnoreCase("Content-Length") && !name.equalsIgnoreCase("Content-Encoding") && !name.equalsIgnoreCase("Transfer-Encoding")) {
                    headers.put(name, android.text.TextUtils.join(", ", header.getValue()));
                }
            }
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream input = connection.getInputStream()) {
                byte[] buffer = new byte[8192];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    bytes.write(buffer, 0, count);
                    if (bytes.size() > 8 * 1024 * 1024) return null;
                }
            }
            String html = bytes.toString("UTF-8");
            Matcher head = Pattern.compile("<head(?:\\s[^>]*)?>", Pattern.CASE_INSENSITIVE).matcher(html);
            if (!head.find()) return null;
            String patched = html.substring(0, head.end()) + bootstrapInjection() + html.substring(head.end());
            headers.put("Cache-Control", "no-store");
            return new WebResourceResponse("text/html", "UTF-8", status, "OK", headers,
                    new ByteArrayInputStream(patched.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception error) { return null; }
        finally { if (connection != null) connection.disconnect(); }
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        container = new FrameLayout(this);
        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        CookieManager.getInstance().setAcceptCookie(true);
        webView.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!"https".equalsIgnoreCase(uri.getScheme())) return null;
                if (isSite(uri)) {
                    if ("/__zhuiju_app__/bootstrap.js".equals(uri.getPath())) return localScript("app-bootstrap.js");
                    if (request.isForMainFrame() && "GET".equals(request.getMethod())) return compatiblePage(request);
                }
                if ("cdn.jsdelivr.net".equalsIgnoreCase(uri.getHost())
                        && "/npm/hls.js@1.5.17/dist/hls.min.js".equals(uri.getPath())) return localScript("hls.min.js");
                return null;
            }

            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                closeBridgeForNavigation();
            }

            @Override public void onPageCommitVisible(WebView view, String url) {
                navigationGeneration++;
                nativeBridgeEnabled = isSite(Uri.parse(url)) && !originAwareBridgeUnsupported
                        && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
                        && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request.getUrl(), request.isForMainFrame(), request.hasGesture());
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(Uri.parse(url), true, false);
            }
        });
        chromeClient = new WebChromeClient() {
            @Override public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreenView != null) { callback.onCustomViewHidden(); return; }
                fullscreenView = view;
                fullscreenCallback = callback;
                previousOrientation = getRequestedOrientation();
                previousSystemUi = getWindow().getDecorView().getSystemUiVisibility();
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                getWindow().getDecorView().setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
                container.setPadding(0, 0, 0, 0);
                webView.setVisibility(View.GONE);
                container.addView(view, new FrameLayout.LayoutParams(-1, -1));
            }

            @Override public void onHideCustomView() {
                hideFullscreen();
            }
        };
        webView.setWebChromeClient(chromeClient);
        installOriginAwareBridge();
        container.addView(webView, new FrameLayout.LayoutParams(-1, -1));
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }
        container.setOnApplyWindowInsetsListener((view, insets) -> {
            if (fullscreenView == null) {
                view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            } else { view.setPadding(0, 0, 0, 0); }
            return insets;
        });
        setContentView(container);
        if (state == null || webView.restoreState(state) == null) webView.loadUrl(HOME);
    }

    @Override protected void onSaveInstanceState(Bundle outState) {
        webView.saveState(outState);
        super.onSaveInstanceState(outState);
    }

    private void handleBack() {
        if (backDispatchPending) return;
        String current = webView.getUrl();
        if (nativeBridgeEnabled && current != null && isSite(Uri.parse(current))) {
            backDispatchPending = true;
            webView.evaluateJavascript("window.__zhuijuHandleBack ? window.__zhuijuHandleBack() : false", value -> {
                backDispatchPending = false;
                if ("true".equals(value)) return;
                if (fullscreenView != null) chromeClient.onHideCustomView();
                else if (webView.canGoBack()) webView.goBack();
                else moveTaskToBack(true);
            });
            return;
        }
        if (fullscreenView != null) chromeClient.onHideCustomView();
        else if (webView.canGoBack()) webView.goBack();
        else moveTaskToBack(true);
    }

    @Override public void onBackPressed() { handleBack(); }

    @Override protected void onPause() {
        webView.evaluateJavascript("Array.prototype.forEach.call(document.querySelectorAll('video,audio'),function(media){media.pause();});", null);
        CookieManager.getInstance().flush();
        webView.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        webView.onResume();
    }

    @Override protected void onDestroy() {
        if (fullscreenView != null) chromeClient.onHideCustomView();
        ((ViewGroup) webView.getParent()).removeView(webView);
        webView.destroy();
        closeBridgeForNavigation();
        if (bridgeScriptHandler != null) bridgeScriptHandler.remove();
        try { WebViewCompat.removeWebMessageListener(webView, BRIDGE_NAME); } catch (RuntimeException ignored) { }
        super.onDestroy();
    }
}
