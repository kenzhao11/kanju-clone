package org.dpdns.zhuiju;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.hardware.display.DisplayManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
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
    private WebViewClient webViewClient;
    private int previousOrientation;
    private int previousSystemUi;
    private static final String TRUSTED_ORIGIN = "https://zhuiju.dpdns.org";
    private static final String BRIDGE_NAME = "NativeBridge";
    private boolean nativeBridgeEnabled;
    private boolean originAwareBridgeUnsupported;
    private androidx.webkit.ScriptHandler bridgeScriptHandler;
    private boolean playerFullscreenReported;
    private boolean webMediaPlaying;
    private PowerManager.WakeLock castWakeLock;
    private DisplayManager.DisplayListener castDisplayListener;
    private boolean backDispatchPending;
    private long navigationGeneration;
    private PhoneDownloadQueue downloadQueue;
    private final Object downloadLifecycleLock = new Object();
    private boolean destroyed;
    private boolean pageCommitted;
    private boolean pendingDownloadServiceStart;
    private static final String DOWNLOAD_PREFS="phone-download-preferences";
    private static final String NOTIFICATION_PERMISSION_ASKED="notification-permission-asked";
    private android.content.BroadcastReceiver downloadEventsReceiver;
    public interface EpisodeResolver { JSONObject resolve(String show, String episode, String line, String title, String label) throws Exception; }
    private EpisodeResolver episodeResolver = (show, episode, line, title, label) ->
            PhoneDownloadResolver.resolveBestForDownload(getApplicationContext(), show, episode, line, title, label, HOME);
    private final java.util.concurrent.ExecutorService downloadExecutor = java.util.concurrent.Executors.newSingleThreadExecutor();

    static boolean shouldRequestDownloadNotificationPermission(int sdk,boolean asked,boolean granted){return sdk>=33&&!asked&&!granted;}
    private void startDownloadServiceForFirstDownload(){
        if(Build.VERSION.SDK_INT<33){startDownloadService();return;}
        android.content.SharedPreferences prefs=getSharedPreferences(DOWNLOAD_PREFS,MODE_PRIVATE);
        boolean asked=prefs.getBoolean(NOTIFICATION_PERMISSION_ASKED,false);
        boolean granted=checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)==android.content.pm.PackageManager.PERMISSION_GRANTED;
        if(!shouldRequestDownloadNotificationPermission(Build.VERSION.SDK_INT,asked,granted)){startDownloadService();return;}
        pendingDownloadServiceStart=true;prefs.edit().putBoolean(NOTIFICATION_PERMISSION_ASKED,true).apply();runOnUiThread(()->requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},3019));
    }
    @Override public void onRequestPermissionsResult(int requestCode,String[] permissions,int[] grantResults){super.onRequestPermissionsResult(requestCode,permissions,grantResults);if(requestCode==3019&&pendingDownloadServiceStart){pendingDownloadServiceStart=false;startDownloadService();}}

    private static boolean isSupportedNativeAction(String action) { return "playerFullscreen".equals(action) || "playbackActive".equals(action); }
    private static boolean isSupportedDownloadAction(String action) {
        return "downloadBatch".equals(action) || "downloadSync".equals(action)
                || "downloadControl".equals(action) || "deleteDownload".equals(action) || "myDownloads".equals(action) || "offlineSpeed".equals(action)
                || "playLocal".equals(action) || "openInOtherPlayer".equals(action) || "castOnline".equals(action)
                || "openBatterySettings".equals(action);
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
        if ("playbackActive".equals(action) && (!payload.has("playing") || !(payload.opt("playing") instanceof Boolean))) return "invalid-playback-payload";
        if ("offlineSpeed".equals(action)) {
            if (!(payload.opt("speed") instanceof Number)) return "invalid-speed";
            double rate=payload.optDouble("speed",Double.NaN);boolean valid=false;
            for(float candidate:PhoneOfflinePlayerActivity.SPEEDS)if(candidate==rate)valid=true;
            if(!valid)return "invalid-speed";
        }
        if ("downloadBatch".equals(action)) {
            JSONArray items=payload.optJSONArray("items");
            if (items==null || items.length()==0 || items.length()>100) return "invalid-download-batch";
        }
        if ("downloadControl".equals(action) && (payload.optString("id", "").isEmpty()
                || !java.util.Arrays.asList("pause","resume","retry","cancel").contains(payload.optString("command", "")))) return "invalid-download-control";
        if ("deleteDownload".equals(action) && payload.optString("id", "").isEmpty()
                && payload.optString("showId", "").isEmpty() && payload.optString("epKey", "").isEmpty()) return "invalid-download-delete";
        if (("playLocal".equals(action) || "openInOtherPlayer".equals(action)) && payload.optString("path", "").isEmpty()) return "invalid-local-playback";
        if ("castOnline".equals(action)) {
            String url = payload.optString("url", "");
            String kind = payload.optString("kind", "");
            if (url.isEmpty() || !(url.startsWith("https://") || url.startsWith("http://"))
                    || !(kind.isEmpty() || "hls".equals(kind) || "mp4".equals(kind))) return "invalid-cast-online";
        }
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
                            if ("playbackActive".equals(action)) { webMediaPlaying = payload.optBoolean("playing"); syncWebPlaybackKeepAwake(); pushMirroringFlagToPage(); return; }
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
        if ("offlineSpeed".equals(action)) { if(bridgeRejectionReason(TRUSTED_ORIGIN,true,payload)==null)getSharedPreferences("phone-offline-player",MODE_PRIVATE).edit().putFloat("kj-speed",(float)payload.optDouble("speed",1)).apply();return; }
        if ("downloadSync".equals(action)) {
            android.content.SharedPreferences prefs=getSharedPreferences("phone-offline-player",MODE_PRIVATE);
            if(!prefs.contains("kj-speed")&&payload.opt("speed") instanceof Number){double rate=payload.optDouble("speed",1);for(float candidate:PhoneOfflinePlayerActivity.SPEEDS)if(candidate==rate)prefs.edit().putFloat("kj-speed",candidate).apply();}
            if(prefs.contains("kj-speed"))sendToPage("window.__zhuijuOfflineSpeed && window.__zhuijuOfflineSpeed("+prefs.getFloat("kj-speed",1f)+");");
            /* downloadSync 是页面打开后 800ms / 回前台时 JS 主动问一次的低频同步，顺带刷新存储数字。 */
            sendDownloadSnapshot(true); return;
        }
        if ("myDownloads".equals(action)) { startActivity(new Intent(this,PhoneDownloadLibraryActivity.class)); sendDownloadSnapshot(); return; }
        if ("openBatterySettings".equals(action)) { PhoneCastBatteryGuard.openSettings(this); return; }
        if ("playLocal".equals(action)) { openLocalPlayback(payload.optString("path", "")); return; }
        if ("openInOtherPlayer".equals(action)) { openInOtherPlayer(payload.optString("path", "")); return; }
        if ("castOnline".equals(action)) { openCastOnline(payload); return; }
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
                        /* 网页入口（window.__zhuijuDownloadSource）已解析好的地址：过同一套 validateResolution 校验
                           （showId/idx/kind/https/无用户信息/不是站点页面）后直接用，不再自己重新解析；
                           旧网页没带 url 或校验不过，仍由原生解析器解析。 */
                        JSONObject resolved = null;
                        String providedUrl = item.optString("url", "");
                        if (!providedUrl.isEmpty()) {
                            try {
                                JSONObject source = new JSONObject();
                                source.put("showId", showId); source.put("idx", Integer.parseInt(ep)); source.put("epKey", ep);
                                source.put("kind", item.optString("kind", "")); source.put("url", providedUrl);
                                source.put("verified", "1".equals(item.optString("verified", "")) || "true".equals(item.optString("verified", "")));
                                JSONObject checked = PhoneDownloadResolver.validateResolution(showId, ep, source.toString());
                                if (checked != null) {
                                    checked.put("title", title == null ? "" : title);
                                    checked.put("epLabel", item.optString("epLabel", ""));
                                    checked.put("line", item.optString("line", ""));
                                    checked.put("lineLabel", item.optString("lineLabel", item.optString("line", "")));
                                    resolved = checked;
                                }
                            } catch (Exception ignoredProvided) { resolved = null; }
                        }
                        if (resolved == null) resolved = episodeResolver.resolve(showId, ep, item.optString("line", ""), title, item.optString("epLabel"));
                        resolved.put("cover", show == null ? "" : show.optString("cover", ""));
                        resolved.put("showTotal", show == null ? 0 : show.optInt("total", 0));
                        synchronized (downloadLifecycleLock) {
                            if (destroyed || downloadQueue == null) return;
                            JSONObject stored = downloadQueue.enqueue(resolved);
                            if (stored == null) sendDownloadEvent("failed", "", showId, ep, "片源未通过站内验证");
                            else { sendDownloadSnapshot(); startDownloadServiceForFirstDownload(); }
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
        if ("deleteDownload".equals(action)) { String path=payload.optString("path", ""); String deleteGen=payload.optString("deleteGen", ""); Intent delete=new Intent(this,PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_DELETE).putExtra("id",id).putExtra("path",path).putExtra("showId",payload.optString("showId")).putExtra("epKey",payload.optString("epKey")).putExtra("deleteGen",deleteGen);try{if(Build.VERSION.SDK_INT>=26)startForegroundService(delete);else startService(delete);}catch(RuntimeException denied){sendDeleteResult(false,payload.optString("showId"),payload.optString("epKey"),path,"删除服务启动失败",deleteGen);}sendDownloadSnapshot();return; }
        if ("downloadControl".equals(action)) {
            String command = payload.optString("command", "");
            if ("retry".equals(command)) { retryDownload(id); return; }
            Intent control = new Intent(this, PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_CONTROL)
                    .putExtra("id", id).putExtra("command", command);
            try { if (Build.VERSION.SDK_INT >= 26) startForegroundService(control); else startService(control); }
            catch (RuntimeException denied) { android.util.Log.e("PhoneDownloadService", "Download control handoff failed", denied); }
            sendDownloadSnapshot();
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
                String resolutionFailure = null;
                try { resolved = episodeResolver.resolve(failed.optString("showId"), failed.optString("epKey"), "", failed.optString("title"), failed.optString("epLabel")); }
                catch (Exception error) { DownloadDiagnostics.failure("retry-resolve",null,error); resolutionFailure = DownloadDiagnostics.message(error); }
                synchronized (downloadLifecycleLock) {
                    if (destroyed || downloadQueue == null) return;
                    if (resolutionFailure != null) {
                        downloadQueue.retryFailedResolution(id, failed.optString("showId"), failed.optString("epKey"),
                                failed.optString("title"), failed.optString("epLabel"), failed.optString("cover"), failed.optInt("showTotal"), resolutionFailure);
                        sendDownloadEvent("failed", id, failed.optString("showId"), failed.optString("epKey"), resolutionFailure);
                    } else if (downloadQueue.retry(id, resolved) == null) {
                        sendDownloadEvent("failed", id, failed.optString("showId"), failed.optString("epKey"), "重试片源校验失败");
                    } else startDownloadService();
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

    /* 网页「我的下载」行里存的是相对路径（Downloads/文件名，或旧 HLS 包 Downloads/hls-<id>/index.m3u8），
       原生任务里是绝对路径：必须整段相对路径（任务路径截到 /Downloads/ 的尾巴）或包文件夹里的任务 id
       对上号才认。只按最后文件名认会把每集同名的 index.m3u8 串到第一集——清单名绝不兜底；
       裸文件名只在唯一匹配时才认。 */
    private JSONObject findDoneDownloadByPath(String path) {
        if (path == null || path.isEmpty()) return null;
        String normalized = path.replace('\\', '/');
        String name = normalized;
        int slash = name.lastIndexOf('/');
        if (slash >= 0) name = name.substring(slash + 1);
        if (name.isEmpty()) return null;
        String hlsTaskId = null;
        if ("index.m3u8".equals(name)) {
            int hlsSlash = normalized.lastIndexOf("/hls-");
            if (hlsSlash > 0) {
                String folder = normalized.substring(hlsSlash + 5, normalized.length() - "/index.m3u8".length());
                if (!folder.isEmpty() && folder.indexOf('/') < 0) hlsTaskId = folder;
            }
        }
        synchronized (downloadLifecycleLock) {
            if (destroyed || downloadQueue == null) return null;
            JSONArray rows = downloadQueue.snapshot();
            JSONObject byName = null;
            boolean ambiguousName = false;
            for (int i = 0; i < rows.length(); i++) {
                JSONObject task = rows.optJSONObject(i);
                if (task == null || !"done".equals(task.optString("status"))) continue;
                String stored = task.optString("path", "").replace('\\', '/');
                int downloadsAt = stored.indexOf("/Downloads/");
                String tail = downloadsAt >= 0 ? stored.substring(downloadsAt + 1) : stored;
                if (stored.equals(normalized) || tail.equals(normalized)) return task;
                if (hlsTaskId != null && hlsTaskId.equals(task.optString("id", "")) && "index.m3u8".equals(stored.substring(stored.lastIndexOf('/') + 1))) return task;
                if (!"index.m3u8".equals(name) && (stored.endsWith("/" + name) || name.equals(task.optString("name", "")))) {
                    if (byName != null) ambiguousName = true; else byName = task;
                }
            }
            return ambiguousName ? null : byName;
        }
    }

    private void openLocalPlayback(String path) {
        JSONObject task = findDoneDownloadByPath(path);
        if (task == null || task.optString("id", "").isEmpty()) {
            android.widget.Toast.makeText(this, "这一集的文件已经不在了，请重新下载", android.widget.Toast.LENGTH_SHORT).show();
            return;
        }
        startActivity(new Intent(this, PhoneOfflinePlayerActivity.class).putExtra("id", task.optString("id")));
    }

    private static final int REQUEST_CAST_ONLINE = 7401;

    /* 在线投屏：先暂停并记住网页播放器进度（手机必须静音，声音从电视出），再开遥控页；
       遥控页退出时把电视当前进度/集号回传，onActivityResult 里切集（如有）并从该进度续播。 */
    private void openCastOnline(JSONObject payload) {
        sendToPage("var __v=document.getElementById('video'); if(__v){window.__zhuijuCastPositionMs=Math.round((__v.currentTime||0)*1000); try{__v.pause();}catch(e){}}");
        Intent cast = new Intent(this, PhoneCastActivity.class)
                .putExtra("mode", "online")
                .putExtra("title", payload.optString("title", ""))
                .putExtra("epLabel", payload.optString("epLabel", ""))
                .putExtra("epKey", payload.optString("epKey", ""))
                .putExtra("showId", payload.optString("showId", ""))
                .putExtra("line", payload.optString("line", ""))
                .putExtra("url", payload.optString("url", ""))
                .putExtra("kind", payload.optString("kind", ""))
                .putExtra("positionMs", Math.max(0, payload.optLong("positionMs", 0)));
        JSONArray episodes = payload.optJSONArray("episodes");
        if (episodes != null) cast.putExtra("episodes", episodes.toString());
        try { startActivityForResult(cast, REQUEST_CAST_ONLINE); }
        catch (RuntimeException denied) {
            android.widget.Toast.makeText(this, "投屏打开失败，请稍后再试。", android.widget.Toast.LENGTH_SHORT).show();
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_CAST_ONLINE || resultCode != RESULT_OK || data == null) return;
        long positionMs = Math.max(0, data.getLongExtra("positionMs", 0));
        String epKey = data.getStringExtra("epKey") == null ? "" : data.getStringExtra("epKey");
        String resume = "window.__zhuijuCastResume && window.__zhuijuCastResume("
                + JSONObject.quote(epKey) + "," + positionMs + ");";
        sendToPage(resume);
    }

    private void openInOtherPlayer(String path) {
        JSONObject task = findDoneDownloadByPath(path);
        java.io.File downloads = new java.io.File(getFilesDir(), "Downloads");
        java.io.File file = task == null ? null : new java.io.File(task.optString("path", ""));
        if (file == null || !PhoneDownloadLibrary.isShareableCompletedFile(downloads, "done", file.getAbsolutePath())) {
            android.widget.Toast.makeText(this, "这个文件无法用其他播放器打开", android.widget.Toast.LENGTH_SHORT).show();
            return;
        }
        try {
            android.net.Uri uri = androidx.core.content.FileProvider.getUriForFile(this, getPackageName() + ".downloads", file);
            String mime = getContentResolver().getType(uri);
            if (mime == null) mime = "video/*";
            Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(view);
        } catch (RuntimeException failure) {
            android.widget.Toast.makeText(this, "没有可用的外部播放器", android.widget.Toast.LENGTH_SHORT).show();
        }
    }

    private void sendDeleteResult(boolean ok,String showId,String epKey,String path,String reason,String deleteGen) {
        JSONObject event=new JSONObject();try{event.put("event","deleteResult");event.put("ok",ok);event.put("showId",showId);event.put("epKey",epKey);event.put("path",path);event.put("reason",reason);event.put("deleteGen",deleteGen==null?"":deleteGen);}catch(Exception ignored){return;}sendToPage("window.__zhuijuDownloads && window.__zhuijuDownloads('deleteResult',JSON.parse("+JSONObject.quote(event.toString())+"))");
    }

    private void sendDownloadSnapshot() { sendDownloadSnapshot(false); }

    /* refreshStorage 只在低频时机传 true：页面打开（onPageFinished / downloadSync）、
       下载完成（done）、删除结果（deleteResult）。sendStorageInfo 要递归扫整个 Downloads
       目录算 used，绝不能跟着进度快照走——进度事件每 500ms / 1MB 一次，批量入队也是逐集
       快照，顺带重算就是把整棵下载目录重扫一遍烧磁盘 I/O。 */
    private void sendDownloadSnapshot(boolean refreshStorage) {
        JSONArray rows = downloadQueue == null ? new JSONArray() : downloadQueue.snapshot();
        /* 库里写着 done、文件却已经不在：给每一行标上 fileMissing，网页据此标成「文件丢失」。 */
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null || !"done".equals(row.optString("status"))) continue;
            String path = row.optString("path", "");
            boolean missing = path.isEmpty() || !new java.io.File(path).isFile();
            taskSafePut(row, "fileMissing", missing);
        }
        JSONObject event = new JSONObject();
        try { event.put("kind", "snapshot"); event.put("tasks", rows); } catch (Exception ignored) { return; }
        sendToPage("window.__zhuijuDownloads && window.__zhuijuDownloads('snapshot',JSON.parse(" + JSONObject.quote(rows.toString()) + "))");
        if (refreshStorage) sendStorageInfo();
    }

    /* 「已使用」= 下载目录里所有已下载文件大小之和（含旧 HLS 包内分片）；剩余空间取系统真实可用容量。
       只由低频时机触发（见 sendDownloadSnapshot(boolean)）：页面打开/downloadSync、下载完成、删除后。 */
    static long downloadedBytesOnDisk(java.io.File root) {
        if (root == null || !root.isDirectory()) return 0;
        long total = 0;
        java.util.ArrayDeque<java.io.File> stack = new java.util.ArrayDeque<>();
        stack.push(root);
        while (!stack.isEmpty()) {
            java.io.File[] children = stack.pop().listFiles();
            if (children == null) continue;
            for (java.io.File child : children) {
                if (child.isDirectory()) stack.push(child);
                else if (child.isFile()) total += child.length();
            }
        }
        return total;
    }

    private void sendStorageInfo() {
        java.io.File downloads = new java.io.File(getFilesDir(), "Downloads");
        long used = downloadedBytesOnDisk(downloads);
        long free;
        try { free = new android.os.StatFs(getFilesDir().getAbsolutePath()).getAvailableBytes(); }
        catch (RuntimeException ignored) { return; }
        JSONObject payload = new JSONObject();
        try { payload.put("used", used); payload.put("free", free); } catch (Exception ignored) { return; }
        sendToPage("window.__zhuijuStorage && window.__zhuijuStorage(" + payload.toString() + ");");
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
        syncWebPlaybackKeepAwake();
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
                ? "{playerFullscreen:true,playbackActive:true,downloadBatch:true,downloadSync:true,downloadControl:true,deleteDownload:true,myDownloads:true,playLocal:true,openInOtherPlayer:true,castOnline:true,openBatterySettings:true}" : "{}";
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

    private WebView createConfiguredWebView() {
        WebView view = new WebView(this);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        CookieManager.getInstance().setAcceptCookie(true);
        view.setWebViewClient(webViewClient());
        view.setWebChromeClient(chromeClient());
        return view;
    }

    private WebViewClient webViewClient() {
        if (webViewClient != null) return webViewClient;
        webViewClient = new WebViewClient() {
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

            @Override public void onPageFinished(WebView view, String url) {
                /* 页面可交互后重推一遍当前快照+存储：加载期间完成的下载事件若在 bootstrap
                   定义 __zhuijuDownloads 之前 eval 会被守卫吞掉而永久丢失，格子停在旧状态；
                   快照是全量当前状态，重推即可自愈（与 iOS didFinish 的 sendDownloadSnapshot 同理）。 */
                if (url != null && isSite(Uri.parse(url))) sendDownloadSnapshot(true);
            }

            @Override public void onPageCommitVisible(WebView view, String url) {
                pageCommitted = true;
                navigationGeneration++;
                nativeBridgeEnabled = isSite(Uri.parse(url)) && !originAwareBridgeUnsupported
                        && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
                        && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
            }

            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                // 渲染进程已退出：这个 WebView 实例已经作废，不能再对它 loadUrl。
                // 移除并销毁旧实例，新建一个重新配置、重装桥接，再加载首页。
                replaceWebViewAfterRenderProcessGone(view);
                return true;
            }

            @Override public void onReceivedError(WebView view,WebResourceRequest request,android.webkit.WebResourceError error){if(request!=null&&request.isForMainFrame())showOfflineFallback();}
            @Override public void onReceivedHttpError(WebView view,WebResourceRequest request,WebResourceResponse response){if(request!=null&&request.isForMainFrame()&&response!=null&&response.getStatusCode()>=500)showOfflineFallback();}
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request.getUrl(), request.isForMainFrame(), request.hasGesture());
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(Uri.parse(url), true, false);
            }
        };
        return webViewClient;
    }

    private WebChromeClient chromeClient() {
        if (chromeClient != null) return chromeClient;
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
        return chromeClient;
    }

    // 渲染进程退出后旧 WebView 作废：先从容器摘掉并销毁，再建新实例、重装桥接、加载首页。
    private void replaceWebViewAfterRenderProcessGone(WebView dead) {
        if (dead == null || dead != webView || destroyed || isFinishing() || container == null) return;
        pageCommitted = false;
        closeBridgeForNavigation();
        if (bridgeScriptHandler != null) { try { bridgeScriptHandler.remove(); } catch (RuntimeException ignored) { } bridgeScriptHandler = null; }
        try { WebViewCompat.removeWebMessageListener(dead, BRIDGE_NAME); } catch (RuntimeException ignored) { }
        nativeBridgeEnabled = false;
        originAwareBridgeUnsupported = false;
        backDispatchPending = false;
        playerFullscreenReported = false;
        int childIndex = container.indexOfChild(dead);
        if (dead.getParent() != null) ((ViewGroup) dead.getParent()).removeView(dead);
        try { dead.destroy(); } catch (RuntimeException ignored) { }
        WebView replacement = createConfiguredWebView();
        webView = replacement;
        int at = childIndex < 0 ? container.getChildCount() : Math.min(childIndex, container.getChildCount());
        container.addView(replacement, at, new FrameLayout.LayoutParams(-1, -1));
        if (fullscreenView != null) hideFullscreen();
        installOriginAwareBridge();
        replacement.loadUrl(HOME);
    }

    @android.annotation.SuppressLint("UnspecifiedRegisterReceiverFlag")
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        container = new FrameLayout(this);
        webView = createConfiguredWebView();
        downloadQueue = new PhoneDownloadQueue(this,false);
        downloadEventsReceiver = new android.content.BroadcastReceiver() {
            @Override public void onReceive(android.content.Context context, Intent intent) {
                synchronized (downloadLifecycleLock) { if (destroyed) return; }
                String event=intent.getStringExtra("event"), raw=intent.getStringExtra("task");
                if (event==null||raw==null) return;
                try { JSONObject task=new JSONObject(raw); if ("snapshot".equals(event)) sendDownloadSnapshot(); else if ("deleteResult".equals(event)) { sendDeleteResult(task.optBoolean("ok"),task.optString("showId"),task.optString("epKey"),task.optString("path"),task.optString("reason"),task.optString("deleteGen"));sendDownloadSnapshot(true); } else { task.put("event",event); sendDownloadPayload(task); sendDownloadSnapshot("done".equals(event)); } }
                catch (Exception invalid) { android.util.Log.w("PhoneDownloadService","Invalid task event",invalid); }
            }
        };
        android.content.IntentFilter filter=new android.content.IntentFilter("org.dpdns.zhuiju.DOWNLOAD_EVENT");
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(downloadEventsReceiver,filter,android.content.Context.RECEIVER_NOT_EXPORTED); else registerReceiver(downloadEventsReceiver,filter);
        installOriginAwareBridge();
        registerCastDisplayListener();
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
        else armRestoreWatchdog();
    }

    // 进程被杀（闪退后被收尸）再被系统用旧 Bundle 拉起时，restoreState 可能恢复到一个永远不会 commit-visible 的页面，只剩黑屏。
    // 8 秒还没见到页面可见就回首页；正常页面 commit-visible 后看护自动失效。
    private void armRestoreWatchdog() {
        pageCommitted = false;
        webView.postDelayed(() -> {
            if (isFinishing() || destroyed || pageCommitted || webView == null) return;
            webView.stopLoading();
            webView.loadUrl(HOME);
        }, 8000);
    }

    @Override protected void onSaveInstanceState(Bundle outState) {
        webView.saveState(outState);
        super.onSaveInstanceState(outState);
    }

    private void showOfflineFallback(){if(isFinishing())return;runOnUiThread(()->{if(isFinishing()||container==null)return;View old=container.findViewWithTag("phone-offline-library");if(old!=null)return;android.widget.Button button=new android.widget.Button(this);button.setTag("phone-offline-library");button.setText("我的下载");FrameLayout.LayoutParams lp=new FrameLayout.LayoutParams(-2,-2,android.view.Gravity.CENTER);container.addView(button,lp);button.setOnClickListener(v->startActivity(new Intent(this,PhoneDownloadLibraryActivity.class)));});}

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

    // REG-046：在线播放保活与离线同一套口径。JS 用 playbackActive 桥消息报告主视频是否在播；
    // 播放中（或原生全屏中）加 FLAG_KEEP_SCREEN_ON 防 30 秒自动锁屏，暂停/播完去掉让屏幕按系统时间熄灭；
    // 投屏中额外持 PARTIAL_WAKE_LOCK，且 onPause 不暂停媒体、不 pauseTimers（见 onPause）。
    private void syncWebPlaybackKeepAwake() {
        boolean keep = webMediaPlaying || fullscreenView != null;
        if (keep) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        boolean casting = webMediaPlaying && PhoneCastDisplay.hasMirroringOrExternalDisplay(this);
        if (casting) acquireCastWakeLock(); else releaseCastWakeLock();
    }
    private void pushMirroringFlagToPage() {
        sendToPage("window.__zhuijuMirroring=" + PhoneCastDisplay.hasMirroringOrExternalDisplay(this) + ";");
    }
    private void acquireCastWakeLock() {
        if (castWakeLock == null) {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE); if (pm == null) return;
            castWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zhuiju:cast-web-playback");
            castWakeLock.setReferenceCounted(false);
        }
        if (!castWakeLock.isHeld()) castWakeLock.acquire();
    }
    private void releaseCastWakeLock() { if (castWakeLock != null && castWakeLock.isHeld()) castWakeLock.release(); }
    private void registerCastDisplayListener() {
        if (castDisplayListener != null) return;
        DisplayManager dm = (DisplayManager) getSystemService(DISPLAY_SERVICE); if (dm == null) return;
        castDisplayListener = new DisplayManager.DisplayListener() {
            @Override public void onDisplayAdded(int id) { syncWebPlaybackKeepAwake(); pushMirroringFlagToPage(); }
            @Override public void onDisplayRemoved(int id) { syncWebPlaybackKeepAwake(); pushMirroringFlagToPage(); }
            @Override public void onDisplayChanged(int id) { syncWebPlaybackKeepAwake(); pushMirroringFlagToPage(); }
        };
        dm.registerDisplayListener(castDisplayListener, new Handler(Looper.getMainLooper()));
    }
    private void unregisterCastDisplayListener() {
        if (castDisplayListener == null) return;
        DisplayManager dm = (DisplayManager) getSystemService(DISPLAY_SERVICE);
        if (dm != null) try { dm.unregisterDisplayListener(castDisplayListener); } catch (RuntimeException ignored) { }
        castDisplayListener = null;
    }

    @Override protected void onPause() {
        boolean casting = webMediaPlaying && PhoneCastDisplay.hasMirroringOrExternalDisplay(this);
        if (!casting) webView.evaluateJavascript("Array.prototype.forEach.call(document.querySelectorAll('video,audio'),function(media){media.pause();});", null);
        CookieManager.getInstance().flush();
        if (!casting) webView.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        webView.onResume();
        android.content.SharedPreferences offlinePrefs=getSharedPreferences("phone-offline-player",MODE_PRIVATE);
        if(offlinePrefs.contains("kj-speed"))sendToPage("window.__zhuijuOfflineSpeed && window.__zhuijuOfflineSpeed("+offlinePrefs.getFloat("kj-speed",1f)+");");
        if (hasPendingDownloads()) startDownloadService();
    }

    private boolean hasPendingDownloads(){
        if(downloadQueue==null)return false;JSONArray rows=downloadQueue.snapshot();
        for(int i=0;i<rows.length();i++){String status=rows.optJSONObject(i).optString("status");if("queued".equals(status)||"running".equals(status))return true;}
        return false;
    }

    private void startDownloadService() {
        if (isFinishing() || isDestroyed()) return;
        Intent service = new Intent(this, PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_START);
        try {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(service); else startService(service);
        } catch (RuntimeException denied) { android.util.Log.e("PhoneDownloadService", "Foreground download service start failed", denied); }
    }

    @Override protected void onDestroy() {
        unregisterCastDisplayListener();
        releaseCastWakeLock();
        synchronized (downloadLifecycleLock) { destroyed = true; }
        if (downloadEventsReceiver != null) { try { unregisterReceiver(downloadEventsReceiver); } catch (IllegalArgumentException ignored) { } downloadEventsReceiver=null; }
        downloadExecutor.shutdownNow();
        if (fullscreenView != null) chromeClient.onHideCustomView();
        if (webView != null) {
            if (webView.getParent() != null) ((ViewGroup) webView.getParent()).removeView(webView);
            webView.destroy();
        }
        closeBridgeForNavigation();
        if (bridgeScriptHandler != null) bridgeScriptHandler.remove();
        PhoneDownloadQueue queue = downloadQueue;
        Thread queueCloser = new Thread(() -> {
            try {
                downloadExecutor.awaitTermination(Long.MAX_VALUE, java.util.concurrent.TimeUnit.NANOSECONDS);
            } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); }
            synchronized (downloadLifecycleLock) { if (queue != null) queue.close(); }
        }, "phone-download-queue-closer");
        queueCloser.setDaemon(true);
        queueCloser.start();
        try { WebViewCompat.removeWebMessageListener(webView, BRIDGE_NAME); } catch (RuntimeException ignored) { }
        super.onDestroy();
    }
}
