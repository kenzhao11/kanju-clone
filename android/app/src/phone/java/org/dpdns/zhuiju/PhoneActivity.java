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
import org.json.JSONArray;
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
    private PhoneDownloadQueue downloadQueue;
    private PhoneDownloadWorker downloadWorker;
    private final Object downloadLifecycleLock = new Object();
    private boolean destroyed;
    public interface EpisodeResolver { JSONObject resolve(String show, String episode, String line, String title, String label) throws Exception; }
    private EpisodeResolver episodeResolver = (show, episode, line, title, label) ->
            PhoneDownloadResolver.resolve(getApplicationContext(), show, episode, line, title, label, HOME);
    private final java.util.concurrent.ExecutorService downloadExecutor = java.util.concurrent.Executors.newSingleThreadExecutor();

    private static boolean isSupportedNativeAction(String action) { return "playerFullscreen".equals(action); }
    private static boolean isSupportedDownloadAction(String action) {
        return "downloadBatch".equals(action) || "downloadSync".equals(action)
                || "downloadControl".equals(action) || "deleteDownload".equals(action) || "myDownloads".equals(action);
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

    private static String bridgeRejectionReason(String origin, boolean mainFrame, JSONObject payload) {
        if (!mainFrame) return "subframe";
        if (!isTrustedBridgeMessage(origin, true)) return "untrusted-origin";
        if (payload == null) return "invalid-payload";
        String action=payload.optString("action", "");
        if (!isSupportedNativeAction(action) && !isSupportedDownloadAction(action)) return "unsupported-action";
        if ("playerFullscreen".equals(action) && (!payload.has("on") || !(payload.opt("on") instanceof Boolean))) return "invalid-fullscreen-payload";
        if ("downloadBatch".equals(action)) {
            JSONArray items=payload.optJSONArray("items");
            if (items==null || items.length()==0 || items.length()>100) return "invalid-download-batch";
        }
        if ("downloadControl".equals(action) && (payload.optString("id", "").isEmpty()
                || !java.util.Arrays.asList("pause","resume","retry","cancel").contains(payload.optString("command", "")))) return "invalid-download-control";
        if ("deleteDownload".equals(action) && payload.optString("id", "").isEmpty()) return "invalid-download-delete";
        return null;
    }

    private static boolean isAcceptedBridgeMessage(String origin, boolean mainFrame, JSONObject payload) {
        return bridgeRejectionReason(origin, mainFrame, payload) == null;
    }

    private static void logBridgeRejection(String reason) {
        android.util.Log.w("PhoneBridge", "discarded message: " + (reason == null ? "untrusted" : reason));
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
                        String origin = sourceOrigin == null ? null : sourceOrigin.toString();
                        if (!nativeBridgeEnabled) { logBridgeRejection("bridge-disabled"); return; }
                        if (!isTrustedBridgeMessage(origin, isMainFrame)) { logBridgeRejection(bridgeRejectionReason(origin,isMainFrame,null)); return; }
                        String json = message.getData();
                        if (json == null || json.length() > 8192) { logBridgeRejection("invalid-message-size"); return; }
                        final JSONObject payload;
                        try { payload = new JSONObject(json); } catch (Exception ignored) { logBridgeRejection("invalid-json"); return; }
                        String rejection=bridgeRejectionReason(origin,isMainFrame,payload);
                        if (rejection != null) { logBridgeRejection(rejection); return; }
                        String action = payload.optString("action", "");
                        webView.post(() -> {
                            String current = webView.getUrl();
                            if (!nativeBridgeEnabled || generation != navigationGeneration || current == null
                                    || !isSite(Uri.parse(current))) return;
                            if ("playerFullscreen".equals(action)) { playerFullscreenReported = payload.optBoolean("on"); return; }
                            handleDownloadMessage(payload);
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

    private void handleDownloadMessage(JSONObject payload) {
        synchronized (downloadLifecycleLock) { if (destroyed || downloadQueue == null) return; }
        String action = payload.optString("action");
        if ("downloadSync".equals(action)) { sendDownloadSnapshot(); return; }
        if ("myDownloads".equals(action)) { sendToPage("window.__zhuijuOpenDownloads && window.__zhuijuOpenDownloads()"); sendDownloadSnapshot(); return; }
        if ("downloadBatch".equals(action)) {
            JSONArray items = payload.optJSONArray("items");
            if (items == null || items.length() == 0 || items.length() > 100) { sendDownloadEvent("failed", "", "", "", "下载请求无效"); return; }
            JSONObject show = payload.optJSONObject("show");
            String showId = show == null ? "" : show.optString("id", "");
            String title = show == null ? "" : show.optString("title", "");
            downloadExecutor.execute(() -> {
                for (int i = 0; i < items.length(); i++) {
                    JSONObject item = items.optJSONObject(i);
                    if (item == null) continue;
                    String ep = item.optString("epKey", "");
                    try {
                        JSONObject resolved = episodeResolver.resolve(showId, ep, item.optString("line", ""), title, item.optString("epLabel"));
                        resolved.put("cover", show == null ? "" : show.optString("cover", ""));
                        resolved.put("showTotal", show == null ? 0 : show.optInt("total", 0));
                        synchronized (downloadLifecycleLock) {
                            if (destroyed || downloadQueue == null) return;
                            JSONObject stored = downloadQueue.enqueue(resolved);
                            if (stored == null) sendDownloadEvent("failed", "", showId, ep, "片源未通过站内验证");
                            else { sendDownloadSnapshot(); if (downloadWorker != null) downloadWorker.kick(); }
                        }
                    } catch (Exception failure) {
                        synchronized (downloadLifecycleLock) {
                            if (destroyed || downloadQueue == null) return;
                            String reason=failure.getMessage()==null?"片源解析失败":failure.getMessage();
                            downloadQueue.enqueueResolutionFailure(showId,ep,title,item.optString("epLabel"),show==null?"":show.optString("cover"),show==null?0:show.optInt("total",0),reason);
                            sendDownloadEvent("failed", "", showId, ep, reason); sendDownloadSnapshot();
                        }
                    }
                }
            });
            return;
        }
        String id = payload.optString("id", "");
        if ("deleteDownload".equals(action)) { String path=payload.optString("path", ""); boolean deleted=downloadWorker != null && downloadWorker.delete(id,path); if(!deleted)sendDeleteResult(false,payload.optString("showId"),payload.optString("epKey"),path,"删除文件失败"); else sendDeleteResult(true,payload.optString("showId"),payload.optString("epKey"),path,""); sendDownloadSnapshot(); return; }
        if ("downloadControl".equals(action)) {
            String command = payload.optString("command", "");
            if ("retry".equals(command)) { retryDownload(id); return; }
            if (downloadWorker != null) downloadWorker.control(id, command); else downloadQueue.control(id, command); sendDownloadSnapshot();
        }
    }

    private void retryDownload(String id) {
        final JSONObject failed;
        synchronized (downloadLifecycleLock) {
            if (destroyed || downloadQueue == null) return;
            failed = findDownload(id);
        }
        if (failed == null) { sendDownloadSnapshot(); return; }
        try {
            downloadExecutor.execute(() -> {
                JSONObject resolved = null;
                boolean resolutionFailed = false;
                try { resolved = episodeResolver.resolve(failed.optString("showId"), failed.optString("epKey"), "", failed.optString("title"), failed.optString("epLabel")); }
                catch (Exception error) { resolutionFailed = true; }
                synchronized (downloadLifecycleLock) {
                    if (destroyed || downloadQueue == null) return;
                    if (resolutionFailed) {
                        downloadQueue.retryFailedResolution(id, failed.optString("showId"), failed.optString("epKey"),
                                failed.optString("title"), failed.optString("epLabel"), failed.optString("cover"), failed.optInt("showTotal"), "重试解析失败");
                        sendDownloadEvent("failed", id, failed.optString("showId"), failed.optString("epKey"), "重试解析失败");
                    } else if (downloadQueue.retry(id, resolved) == null) {
                        sendDownloadEvent("failed", id, failed.optString("showId"), failed.optString("epKey"), "重试片源校验失败");
                    } else if (downloadWorker != null) downloadWorker.kick();
                    sendDownloadSnapshot();
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException shuttingDown) { /* Activity is closing. */ }
    }

    private JSONObject findDownload(String id) {
        if (downloadQueue == null) return null;
        JSONArray rows = downloadQueue.snapshot();
        for (int i = 0; i < rows.length(); i++) if (id.equals(rows.optJSONObject(i).optString("id"))) return rows.optJSONObject(i);
        return null;
    }

    private void sendDeleteResult(boolean ok,String showId,String epKey,String path,String reason) {
        JSONObject event=new JSONObject();try{event.put("event","deleteResult");event.put("ok",ok);event.put("showId",showId);event.put("epKey",epKey);event.put("path",path);event.put("reason",reason);}catch(Exception ignored){return;}sendToPage("window.__zhuijuDownloads && window.__zhuijuDownloads('deleteResult',JSON.parse("+JSONObject.quote(event.toString())+"))");
    }

    private void sendDownloadSnapshot() {
        JSONArray rows = downloadQueue == null ? new JSONArray() : downloadQueue.snapshot();
        JSONObject event = new JSONObject();
        try { event.put("kind", "snapshot"); event.put("tasks", rows); } catch (Exception ignored) { return; }
        sendToPage("window.__zhuijuDownloads && window.__zhuijuDownloads('snapshot',JSON.parse(" + JSONObject.quote(rows.toString()) + "))");
    }

    private void sendDownloadPayload(JSONObject event) {
        sendToPage("window.__zhuijuDownload && window.__zhuijuDownload(JSON.parse(" + JSONObject.quote(event.toString()) + "))");
    }
    private static void taskSafePut(JSONObject object,String key,Object value){try{object.put(key,value);}catch(Exception ignored){}}

    private void sendDownloadEvent(String kind, String id, String showId, String epKey, String reason) {
        JSONObject event = new JSONObject();
        try { event.put("event", kind); event.put("id", id); event.put("showId", showId); event.put("epKey", epKey); event.put("reason", reason); } catch (Exception ignored) { return; }
        sendToPage("window.__zhuijuDownload && window.__zhuijuDownload(JSON.parse(" + JSONObject.quote(event.toString()) + "))");
    }

    private void sendToPage(String javascript) {
        if (webView == null) return;
        webView.post(() -> { String current = webView.getUrl(); if (current != null && isSite(Uri.parse(current))) webView.evaluateJavascript(javascript, null); });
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
                ? "{playerFullscreen:true,downloadBatch:true,downloadSync:true,downloadControl:true,deleteDownload:true,myDownloads:true}" : "{}";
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
        downloadQueue = new PhoneDownloadQueue(this);
        downloadWorker = new PhoneDownloadWorker(this, downloadQueue, (event, task) -> {
            synchronized (downloadLifecycleLock) { if (destroyed) return; }
            if ("snapshot".equals(event)) sendDownloadSnapshot();
            else { taskSafePut(task,"event",event); sendDownloadPayload(task); sendDownloadSnapshot(); }
        });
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
        if (downloadWorker != null) downloadWorker.kick();
    }

    @Override protected void onDestroy() {
        synchronized (downloadLifecycleLock) { destroyed = true; }
        downloadExecutor.shutdownNow();
        if (fullscreenView != null) chromeClient.onHideCustomView();
        ((ViewGroup) webView.getParent()).removeView(webView);
        webView.destroy();
        closeBridgeForNavigation();
        if (bridgeScriptHandler != null) bridgeScriptHandler.remove();
        PhoneDownloadWorker worker = downloadWorker;
        PhoneDownloadQueue queue = downloadQueue;
        if (worker != null) worker.close();
        Thread queueCloser = new Thread(() -> {
            try {
                downloadExecutor.awaitTermination(Long.MAX_VALUE, java.util.concurrent.TimeUnit.NANOSECONDS);
                if (worker != null) worker.awaitTermination();
            } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); }
            synchronized (downloadLifecycleLock) { if (queue != null) queue.close(); }
        }, "phone-download-queue-closer");
        queueCloser.setDaemon(true);
        queueCloser.start();
        try { WebViewCompat.removeWebMessageListener(webView, BRIDGE_NAME); } catch (RuntimeException ignored) { }
        super.onDestroy();
    }
}
