package org.dpdns.zhuiju;

import static org.junit.Assert.*;

import androidx.webkit.WebViewFeature;

import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.net.Uri;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.lang.reflect.Field;
import java.util.Collections;
import java.util.Map;
import org.json.JSONObject;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = {28, 35})
public class PhoneActivityTest {
    private PhoneActivity activity;
    private WebView webView;
    private WebChromeClient chrome;
    private WebViewClient client;

    private Object field(String name) throws Exception {
        Field field = PhoneActivity.class.getDeclaredField(name);
        field.setAccessible(true);
        return field.get(activity);
    }

    @Before public void createActivity() throws Exception {
        activity = Robolectric.buildActivity(PhoneActivity.class).create().get();
        webView = (WebView) field("webView");
        chrome = (WebChromeClient) field("chromeClient");
        client = Shadows.shadowOf(webView).getWebViewClient();
    }

    @Test public void fullscreenRequestsLandscapeAndRestoresOrientationAndBars() {
        activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR);
        activity.getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        AtomicInteger hidden = new AtomicInteger();
        chrome.onShowCustomView(new View(activity), hidden::incrementAndGet);
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, activity.getRequestedOrientation());
        assertEquals(View.GONE, webView.getVisibility());
        assertTrue((activity.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0);
        assertTrue((activity.getWindow().getDecorView().getSystemUiVisibility() & View.SYSTEM_UI_FLAG_FULLSCREEN) != 0);
        chrome.onHideCustomView();
        chrome.onHideCustomView();
        assertEquals(1, hidden.get());
        assertEquals(View.VISIBLE, webView.getVisibility());
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR, activity.getRequestedOrientation());
        assertEquals(View.SYSTEM_UI_FLAG_LAYOUT_STABLE, activity.getWindow().getDecorView().getSystemUiVisibility());
        assertEquals(0, activity.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    @Test public void duplicateFullscreenClosesOnlyNewRequest() {
        AtomicInteger first = new AtomicInteger();
        AtomicInteger second = new AtomicInteger();
        chrome.onShowCustomView(new View(activity), first::incrementAndGet);
        chrome.onShowCustomView(new View(activity), second::incrementAndGet);
        assertEquals(0, first.get());
        assertEquals(1, second.get());
        chrome.onHideCustomView();
        assertEquals(1, first.get());
    }

    @Test public void backClosesFullscreenWithoutLeavingActivity() {
        AtomicInteger hidden = new AtomicInteger();
        chrome.onShowCustomView(new View(activity), hidden::incrementAndGet);
        activity.onBackPressed();
        assertEquals(1, hidden.get());
        assertFalse(activity.isFinishing());
    }

    @Test public void backAtHomeMovesTaskToBackgroundWithoutFinishing() {
        activity.onBackPressed();
        assertFalse(activity.isFinishing());
    }

    @Test public void rotationKeepsTheSameWebViewAndFullscreenSession() throws Exception {
        AtomicInteger hidden = new AtomicInteger();
        chrome.onShowCustomView(new View(activity), hidden::incrementAndGet);
        Configuration landscape = new Configuration(activity.getResources().getConfiguration());
        landscape.orientation = Configuration.ORIENTATION_LANDSCAPE;
        activity.onConfigurationChanged(landscape);
        assertSame(webView, field("webView"));
        assertEquals(View.GONE, webView.getVisibility());
        assertEquals(0, hidden.get());
        chrome.onHideCustomView();
        assertEquals(1, hidden.get());
    }

    @Test public void externalAutomaticNavigationCannotLaunchBrowser() {
        assertTrue(client.shouldOverrideUrlLoading(webView, "https://attacker.example/"));
        assertNull(Shadows.shadowOf(activity).getNextStartedActivity());
    }

    @Test public void fullscreenHasNoExtraSpeedControl() {
        chrome.onShowCustomView(new View(activity), () -> { });
        android.widget.FrameLayout container;
        try { container = (android.widget.FrameLayout) field("container"); }
        catch (Exception error) { throw new AssertionError(error); }
        for (int index = 0; index < container.getChildCount(); index++) {
            assertFalse(container.getChildAt(index) instanceof android.widget.Button);
        }
    }

    @Test public void bridgeActionPolicyAllowsOnlyImplementedPhoneActions() throws Exception {
        java.lang.reflect.Method method = PhoneActivity.class.getDeclaredMethod("isSupportedNativeAction", String.class);
        method.setAccessible(true);
        assertTrue((boolean) method.invoke(null, "playerFullscreen"));
        for (String unsupported : new String[]{"downloadBatch", "myDownloads", "playLocal", "openInOtherPlayer", "downloadSync"}) {
            assertFalse(unsupported, (boolean) method.invoke(null, unsupported));
        }
    }

    @Test public void bootstrapInjectionDeclaresAndroidAndEmptyCapabilitiesBeforeBootstrap() throws Exception {
        java.lang.reflect.Field handler = PhoneActivity.class.getDeclaredField("bridgeScriptHandler");
        handler.setAccessible(true);
        handler.set(activity, null);
        java.lang.reflect.Field unsupported = PhoneActivity.class.getDeclaredField("originAwareBridgeUnsupported");
        unsupported.setAccessible(true);
        unsupported.setBoolean(activity, true);
        java.lang.reflect.Method method = PhoneActivity.class.getDeclaredMethod("bootstrapInjection");
        method.setAccessible(true);
        String injection = (String) method.invoke(activity);
        int platform = injection.indexOf("window.__zhuijuAndroidHost=true");
        int capabilities = injection.indexOf("window.__zhuijuAndroidNativeActions=Object.freeze({})");
        int bootstrap = injection.indexOf("/__zhuiju_app__/bootstrap.js");
        assertTrue("platform marker must be injected even when origin-aware bridge installation fails", platform >= 0);
        assertTrue("degraded bridge must expose an empty native-action set", capabilities > platform);
        assertTrue("fail-closed markers must run before the iOS bootstrap", bootstrap > capabilities);
    }

    @Test public void androidBootstrapDisablesDownloadUiWithoutNativeDownloadSupport() throws Exception {
        String bootstrap;
        try (java.io.InputStream input = activity.getAssets().open("app-bootstrap.js")) {
            bootstrap = new String(input.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        }
        assertTrue("Android download UI must be capability-gated", bootstrap.contains("__zhuijuAndroidNativeActions"));
        assertTrue("Download click must report unsupported capability", bootstrap.contains("nativeDownloadUnavailable"));
        assertTrue("Batch download must fail closed before any queue state is created", bootstrap.contains("androidSupportsNativeAction('downloadBatch'))"));
        assertTrue("Unsupported batch download must resolve without queueing", bootstrap.contains("return Promise.resolve(0);"));
    }

    @Test public void androidBridgeAdapterDoesNotForwardUnsupportedNativeActions() throws Exception {
        String shim;
        try (java.io.InputStream input = activity.getAssets().open("bridge.js")) {
            shim = new String(input.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        }
        assertTrue("Bridge adapter must expose an explicit action allowlist", shim.contains("payload.action !== 'playerFullscreen'"));
        for (String unsupported : new String[]{"downloadBatch", "myDownloads", "playLocal", "openInOtherPlayer", "downloadSync"}) {
            assertFalse("Bridge must not forward " + unsupported, shim.contains("action: '" + unsupported + "'"));
        }
    }

    @Test public void bridgeIsEnabledOnlyWhenOriginAwareMessagingIsSupported() throws Exception {
        boolean featureSupported = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
                && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
        assertEquals(featureSupported, (boolean) field("nativeBridgeEnabled"));
        assertEquals(!featureSupported, (boolean) field("originAwareBridgeUnsupported"));
    }

    @Test public void bridgeAcceptsOnlyTrustedMainFrameOrigin() throws Exception {
        java.lang.reflect.Method method = PhoneActivity.class.getDeclaredMethod("isTrustedBridgeMessage", String.class, boolean.class);
        method.setAccessible(true);
        assertTrue((boolean) method.invoke(null, "https://zhuiju.dpdns.org", true));
        assertTrue((boolean) method.invoke(null, "https://zhuiju.dpdns.org:443", true));
        assertFalse((boolean) method.invoke(null, "https://zhuiju.dpdns.org:444", true));
        assertFalse((boolean) method.invoke(null, "http://zhuiju.dpdns.org", true));
        assertFalse((boolean) method.invoke(null, "https://zhuiju.dpdns.org.attacker.example", true));
        assertFalse((boolean) method.invoke(null, "https://attacker.example", true));
        assertFalse((boolean) method.invoke(null, "null", true));
        assertFalse((boolean) method.invoke(null, "https://user@zhuiju.dpdns.org", true));
        assertFalse((boolean) method.invoke(null, "https://zhuiju.dpdns.org/path", true));
        assertFalse((boolean) method.invoke(null, "https://zhuiju.dpdns.org", false));
    }

    @Test public void notificationPermissionIsRequestedOnlyOnceOnFirstDownloadAndDenialDoesNotBlockService() {
        assertTrue(PhoneActivity.shouldRequestDownloadNotificationPermission(33,false,false));
        assertFalse(PhoneActivity.shouldRequestDownloadNotificationPermission(33,false,true));
        assertFalse(PhoneActivity.shouldRequestDownloadNotificationPermission(33,true,false));
        assertFalse(PhoneActivity.shouldRequestDownloadNotificationPermission(32,false,false));
    }

    @Test public void downloadBridgeMessageRejectsForeignOriginAndSubframes() throws Exception {
        java.lang.reflect.Method method = PhoneActivity.class.getDeclaredMethod("isAcceptedBridgeMessage", String.class, boolean.class, JSONObject.class);
        method.setAccessible(true);
        JSONObject download = new JSONObject().put("action", "downloadSync");
        JSONObject fullscreen = new JSONObject().put("action", "playerFullscreen").put("on", true);
        assertFalse((boolean) method.invoke(null, "https://attacker.example", true, download));
        assertFalse((boolean) method.invoke(null, "https://zhuiju.dpdns.org", false, download));
        assertTrue((boolean) method.invoke(null, "https://zhuiju.dpdns.org", true, download));
        assertFalse((boolean) method.invoke(null, "https://attacker.example", true, fullscreen));
        assertTrue((boolean) method.invoke(null, "https://zhuiju.dpdns.org", true, fullscreen));
    }

    @Test public void trustedOriginCheckRejectsOriginDecoration() throws Exception {
        java.lang.reflect.Method method = PhoneActivity.class.getDeclaredMethod("isTrustedBridgeMessage", String.class, boolean.class);
        method.setAccessible(true);
        assertFalse((boolean) method.invoke(null, "https://zhuiju.dpdns.org?x=1", true));
        assertFalse((boolean) method.invoke(null, "https://zhuiju.dpdns.org#fragment", true));
        assertFalse((boolean) method.invoke(null, "https://zhuiju.dpdns.org:0", true));
    }


    @Test public void blocksUntrustedTopLevelOriginsAndDangerousSchemes() {
        assertFalse(client.shouldOverrideUrlLoading(webView, "https://zhuiju.dpdns.org/player/?id=test"));
        assertTrue(client.shouldOverrideUrlLoading(webView, "https://zhuiju.dpdns.org:444/player/"));
        assertTrue(client.shouldOverrideUrlLoading(webView, "https://zhuiju.dpdns.org.attacker.example/"));
        assertTrue(client.shouldOverrideUrlLoading(webView, "https://user@zhuiju.dpdns.org/"));
        assertTrue(client.shouldOverrideUrlLoading(webView, "javascript:alert(1)"));
        assertTrue(client.shouldOverrideUrlLoading(webView, "file:///sdcard/test.html"));
        assertTrue(client.shouldOverrideUrlLoading(webView, "intent://example"));
    }

    @Test public void bootstrapOnlyServedForTrustedOrigin() {
        assertNotNull(client.shouldInterceptRequest(webView, resource("https://zhuiju.dpdns.org/__zhuiju_app__/bootstrap.js")));
        assertNull(client.shouldInterceptRequest(webView, resource("https://zhuiju.dpdns.org:444/__zhuiju_app__/bootstrap.js")));
        assertNull(client.shouldInterceptRequest(webView, resource("https://attacker.example/__zhuiju_app__/bootstrap.js")));
    }

    @Test public void hlsIsAvailableWithoutCdnNetwork() throws Exception {
        WebResourceResponse response = client.shouldInterceptRequest(webView, resource("https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js"));
        assertNotNull(response);
        assertEquals("application/javascript", response.getMimeType());
        assertTrue(response.getData().available() > 100000);
        response.getData().close();
    }

    @Test public void mainFrameLoadFailureShowsOfflineLibraryEntry() throws Exception {
        client.onReceivedError(webView,mainFrameResource("https://zhuiju.dpdns.org/"),null);
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        View entry=((android.widget.FrameLayout)field("container")).findViewWithTag("phone-offline-library");
        assertNotNull("offline library entry should appear after main-frame load failure",entry);
        assertEquals("我的下载",((android.widget.Button)entry).getText().toString());
    }

    @Test public void fileAndContentAccessAreDisabled() {
        assertFalse(webView.getSettings().getAllowFileAccess());
        assertFalse(webView.getSettings().getAllowContentAccess());
        assertFalse(webView.getSettings().getMediaPlaybackRequiresUserGesture());
    }

    @Test public void pauseStopsAudioAndVideo() {
        activity.onPause();
        assertTrue(Shadows.shadowOf(webView).getLastEvaluatedJavascript().contains("media.pause()"));
    }

    @Test public void pageFinishedRepushesSnapshotAndStorageWithUsedBytesFromDownloads() throws Exception {
        /* S20 code40 复查：已使用页脚一直是「已使用 —」，原生从未推 __zhuijuStorage；
           下载在页面加载期间完成时快照 eval 被「函数还未定义」吞掉，格子停在排队中。
           页面加载完成（onPageFinished）要重推一遍当前快照（其尾部带存储数字，与 iOS sendDownloadSnapshot 同序）。 */
        /* sendToPage 经 webView.post 投递，未挂载窗口的视图要 visible() 挂载后队列才会被执行。 */
        org.robolectric.android.controller.ActivityController<PhoneActivity> controller = Robolectric.buildActivity(PhoneActivity.class).create().start().resume().visible();
        activity = controller.get();
        webView = (WebView) field("webView");
        client = Shadows.shadowOf(webView).getWebViewClient();
        java.io.File downloads = new java.io.File(activity.getFilesDir(), "Downloads");
        assertTrue(downloads.mkdirs());
        java.nio.file.Files.write(new java.io.File(downloads, "ep1.mp4").toPath(), new byte[100]);
        java.io.File pkg = new java.io.File(downloads, "hls-ep2");
        assertTrue(pkg.mkdir());
        java.nio.file.Files.write(new java.io.File(pkg, "seg0.ts").toPath(), new byte[23]);
        webView.loadUrl("https://zhuiju.dpdns.org/");
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        client.onPageFinished(webView, "https://zhuiju.dpdns.org/");
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        String js = Shadows.shadowOf(webView).getLastEvaluatedJavascript();
        assertNotNull("onPageFinished 后要向页面推数据（快照丢失的兜底重推），当前页=" + webView.getUrl(), js);
        assertTrue("页面完成后要推存储数字，网页才能显示已使用: " + js, js.contains("__zhuijuStorage"));
        assertTrue("used 应为 Downloads 内普通文件字节和(100+23，含旧 HLS 包分片): " + js, js.contains("\"used\":123"));
        assertTrue("free 要带真实可用容量: " + js, js.contains("\"free\":"));
    }

    @Test public void progressEventsDoNotRescanStorageButDoneAndDeleteResultDo() throws Exception {
        /* 审核阻断：sendStorageInfo 会递归扫整个 Downloads 目录，不能跟着下载进度事件
           （每 500ms / 1MB 一次）重算。存储数字只在页面打开（onPageFinished/downloadSync）、
           下载完成（done）、删除结果（deleteResult）这类低频时机刷新；进度快照只推任务列表。 */
        org.robolectric.android.controller.ActivityController<PhoneActivity> controller = Robolectric.buildActivity(PhoneActivity.class).create().start().resume().visible();
        activity = controller.get();
        webView = (WebView) field("webView");
        java.io.File downloads = new java.io.File(activity.getFilesDir(), "Downloads");
        assertTrue(downloads.mkdirs());
        java.nio.file.Files.write(new java.io.File(downloads, "ep1.mp4").toPath(), new byte[100]);
        webView.loadUrl("https://zhuiju.dpdns.org/");
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        android.content.BroadcastReceiver receiver = (android.content.BroadcastReceiver) field("downloadEventsReceiver");
        java.util.function.Consumer<String> deliver = event -> {
            android.content.Intent intent = new android.content.Intent("org.dpdns.zhuiju.DOWNLOAD_EVENT");
            intent.putExtra("event", event);
            intent.putExtra("task", "{\"id\":\"ep1\",\"status\":\"running\",\"received\":50,\"total\":100}");
            receiver.onReceive(activity, intent);
            Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        };
        deliver.accept("progress");
        String js = Shadows.shadowOf(webView).getLastEvaluatedJavascript();
        assertNotNull("progress 后应推快照: " + js, js);
        assertTrue("progress 快照应照常推送任务列表: " + js, js.contains("__zhuijuDownloads('snapshot'"));
        assertFalse("progress 是热路径快照，不得顺带重扫 Downloads 推存储数字: " + js, js.contains("__zhuijuStorage"));
        deliver.accept("done");
        js = Shadows.shadowOf(webView).getLastEvaluatedJavascript();
        assertTrue("done（下载完成）要刷新存储数字，页脚才从 — 变成实际占用: " + js, js.contains("__zhuijuStorage"));
        assertTrue("done 后 used 应为 Downloads 内文件字节和: " + js, js.contains("\"used\":100"));
        deliver.accept("deleteResult");
        js = Shadows.shadowOf(webView).getLastEvaluatedJavascript();
        assertTrue("deleteResult 后要刷新存储数字，页脚反映已释放空间: " + js, js.contains("__zhuijuStorage"));
    }

    @Test public void nativeDownloadSnapshotPreservesTwentyFourDoneFilesAndSettlesQueue() throws Exception {
        java.io.File report = java.io.File.createTempFile("phone-download-snapshot", ".log");
        Process process = new ProcessBuilder("node", "src/testPhone/js/download-snapshot-regression.cjs")
                .redirectErrorStream(true).redirectOutput(report).start();
        int exit = process.waitFor();
        String output = new String(java.nio.file.Files.readAllBytes(report.toPath()), java.nio.charset.StandardCharsets.UTF_8);
        assertEquals(output, 0, exit);
        assertTrue(output, output.contains("tests 5") && output.contains("pass 5"));
    }

    /* 网页入口（window.__zhuijuDownloadSource）已解析好的地址：原生校验通过就直接入队，不再自己解析；
       地址不合法（站点页面地址）才退回原生解析器。 */
    @Test public void downloadBatchUsesProvidedWebSourceAndFallsBackWhenInvalid() throws Exception {
        AtomicInteger resolverCalls = new AtomicInteger();
        Field resolverField = PhoneActivity.class.getDeclaredField("episodeResolver");
        resolverField.setAccessible(true);
        resolverField.set(activity, (PhoneActivity.EpisodeResolver) (show, episode, line, title, label) -> {
            resolverCalls.incrementAndGet();
            return new JSONObject().put("showId", show).put("epKey", episode).put("url", "https://media.example/native-" + episode + ".mp4").put("kind", "mp4");
        });
        java.lang.reflect.Method handle = PhoneActivity.class.getDeclaredMethod("handleDownloadMessage", JSONObject.class);
        handle.setAccessible(true);
        Field queueField = PhoneActivity.class.getDeclaredField("downloadQueue");
        queueField.setAccessible(true);
        PhoneDownloadQueue queue = (PhoneDownloadQueue) queueField.get(activity);
        JSONObject valid = new JSONObject().put("epKey", "0").put("epLabel", "第1集")
                .put("url", "https://media.example/web-0.mp4").put("kind", "mp4").put("verified", "1")
                .put("line", "official-v|1080P-官方V").put("lineLabel", "1080P-官方V");
        JSONObject payload = new JSONObject().put("action", "downloadBatch")
                .put("show", new JSONObject().put("id", "web-show").put("title", "测试剧").put("total", 2))
                .put("items", new org.json.JSONArray().put(valid));
        handle.invoke(activity, payload);
        JSONObject stored = null;
        long deadline = System.currentTimeMillis() + 5000;
        while (System.currentTimeMillis() < deadline) {
            org.json.JSONArray rows = queue.snapshot();
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.optJSONObject(i);
                if (row != null && "web-show".equals(row.optString("showId")) && "0".equals(row.optString("epKey"))) stored = row;
            }
            if (stored != null) break;
            Thread.sleep(50);
        }
        assertNotNull("web-resolved item must be enqueued", stored);
        assertEquals("https://media.example/web-0.mp4", stored.getString("url"));
        assertEquals("1080P-官方V", stored.getString("lineLabel"));
        assertEquals("native resolver must not run for a valid web source", 0, resolverCalls.get());
        /* 页面地址不是媒体地址：校验不过，退回原生解析器。 */
        JSONObject invalid = new JSONObject().put("epKey", "1").put("epLabel", "第2集")
                .put("url", "https://zhuiju.dpdns.org/player/?id=web-show").put("kind", "mp4");
        JSONObject second = new JSONObject().put("action", "downloadBatch")
                .put("show", new JSONObject().put("id", "web-show").put("title", "测试剧").put("total", 2))
                .put("items", new org.json.JSONArray().put(invalid));
        handle.invoke(activity, second);
        JSONObject fallback = null;
        deadline = System.currentTimeMillis() + 5000;
        while (System.currentTimeMillis() < deadline) {
            org.json.JSONArray rows = queue.snapshot();
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.optJSONObject(i);
                if (row != null && "web-show".equals(row.optString("showId")) && "1".equals(row.optString("epKey"))) fallback = row;
            }
            if (fallback != null) break;
            Thread.sleep(50);
        }
        assertNotNull("invalid web source must fall back to native resolver", fallback);
        assertEquals("https://media.example/native-1.mp4", fallback.getString("url"));
        assertEquals(1, resolverCalls.get());
        queue.delete(stored.getString("id"));
        queue.delete(fallback.getString("id"));
    }

    @Test public void destroyClosesFullscreenAndRestoresCallback() {
        AtomicInteger hidden = new AtomicInteger();
        chrome.onShowCustomView(new View(activity), hidden::incrementAndGet);
        activity.onDestroy();
        assertEquals(1, hidden.get());
    }

    @Test public void retryKeepsUnavailableLineReasonInQueue() throws Exception {
        PhoneDownloadQueue queue=(PhoneDownloadQueue)field("downloadQueue");
        JSONObject failed=queue.enqueueResolutionFailure("show-unavailable","1","谷雨","第1集","",1,"old");
        java.lang.reflect.Field resolverField=PhoneActivity.class.getDeclaredField("episodeResolver");resolverField.setAccessible(true);
        resolverField.set(activity,(PhoneActivity.EpisodeResolver)(s,e,l,t,n)->{throw new IllegalStateException("线路暂时不可用（HTTP 502）");});
        java.lang.reflect.Method retry=PhoneActivity.class.getDeclaredMethod("retryDownload",String.class);retry.setAccessible(true);retry.invoke(activity,failed.getString("id"));
        java.util.concurrent.ExecutorService executor=(java.util.concurrent.ExecutorService)field("downloadExecutor");executor.submit(()->{}).get(3,java.util.concurrent.TimeUnit.SECONDS);
        JSONObject result=null;org.json.JSONArray rows=queue.snapshot();for(int i=0;i<rows.length();i++)if(failed.getString("id").equals(rows.getJSONObject(i).getString("id")))result=rows.getJSONObject(i);
        assertNotNull(result);assertEquals("failed",result.getString("status"));assertEquals("线路暂时不可用（HTTP 502）",result.getString("reason"));
    }

    @Test public void retryResolutionRunsOffMainThread() throws Exception {
        Object queue = field("downloadQueue");
        JSONObject failed = (JSONObject) queue.getClass().getMethod("enqueueResolutionFailure", String.class, String.class,
                String.class, String.class, String.class, int.class, String.class)
                .invoke(queue, "show", "1", "剧", "第1集", "", 1, "初次解析失败");
        AtomicInteger resolverThread = new AtomicInteger();
        java.util.concurrent.CountDownLatch finished = new java.util.concurrent.CountDownLatch(1);
        Class<?> resolverType = PhoneActivity.EpisodeResolver.class;
        Object resolver = java.lang.reflect.Proxy.newProxyInstance(resolverType.getClassLoader(), new Class<?>[]{resolverType},
                (proxy, method, args) -> {
                    resolverThread.set(android.os.Looper.myLooper() == android.os.Looper.getMainLooper() ? 1 : 2);
                    finished.countDown();
                    throw new java.io.IOException("fixture stop after thread check");
                });
        java.lang.reflect.Field resolverField = PhoneActivity.class.getDeclaredField("episodeResolver");
        resolverField.setAccessible(true);
        resolverField.set(activity, resolver);
        java.lang.reflect.Method retry = PhoneActivity.class.getDeclaredMethod("retryDownload", String.class);
        retry.setAccessible(true);
        retry.invoke(activity, failed.getString("id"));
        assertTrue("retry resolver should execute asynchronously", finished.await(3, java.util.concurrent.TimeUnit.SECONDS));
        assertEquals("resolver must not run on UI/main thread", 2, resolverThread.get());
    }

    @Test public void destroyWhileBatchResolutionIsInFlightSkipsClosedQueueCallback() throws Exception {
        Object queue = field("downloadQueue");
        Class<?> resolverType = PhoneActivity.EpisodeResolver.class;
        java.util.concurrent.CountDownLatch entered = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.atomic.AtomicReference<Throwable> uncaught = new java.util.concurrent.atomic.AtomicReference<>();
        Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> uncaught.compareAndSet(null, error));
        try {
            Object resolver = java.lang.reflect.Proxy.newProxyInstance(resolverType.getClassLoader(), new Class<?>[]{resolverType},
                    (proxy, method, args) -> {
                        entered.countDown();
                        boolean released = false;
                        while (!released) {
                            try { release.await(); released = true; }
                            catch (InterruptedException ignored) { /* keep the parser blocked until the test releases it */ }
                        }
                        throw new java.io.IOException("fixture after release");
                    });
            java.lang.reflect.Field resolverField = PhoneActivity.class.getDeclaredField("episodeResolver");
            resolverField.setAccessible(true);
            resolverField.set(activity, resolver);
            JSONObject episode = new JSONObject().put("epKey", "2").put("epLabel", "第2集");
            JSONObject payload = new JSONObject().put("action", "downloadBatch")
                    .put("show", new JSONObject().put("id", "show").put("title", "剧").put("total", 2))
                    .put("items", new org.json.JSONArray().put(episode));
            java.lang.reflect.Method handle = PhoneActivity.class.getDeclaredMethod("handleDownloadMessage", JSONObject.class);
            handle.setAccessible(true);
            handle.invoke(activity, payload);
            assertTrue("batch resolver should enter before Activity teardown", entered.await(3, java.util.concurrent.TimeUnit.SECONDS));
            activity.onDestroy();
            release.countDown();
            Field executorField = PhoneActivity.class.getDeclaredField("downloadExecutor");
            executorField.setAccessible(true);
            assertTrue("batch resolver must terminate", ((java.util.concurrent.ExecutorService) executorField.get(activity))
                    .awaitTermination(3, java.util.concurrent.TimeUnit.SECONDS));
            assertNull("destroyed batch callback must not access a closed queue", uncaught.get());
        } finally {
            release.countDown();
            Thread.setDefaultUncaughtExceptionHandler(previous);
        }
    }

    @Test public void renderProcessGoneReplacesWebViewInsteadOfReusingDeadInstance() throws Exception {
        android.webkit.RenderProcessGoneDetail detail = new android.webkit.RenderProcessGoneDetail() {
            @Override public boolean didCrash() { return true; }
            @Override public int rendererPriorityAtExit() { return 0; }
        };
        WebView dead = webView;
        assertTrue(client.onRenderProcessGone(dead, detail));
        WebView replacement = (WebView) field("webView");
        assertNotSame("render-process-gone must not reuse the dead WebView instance", dead, replacement);
        assertNull("dead WebView must be removed from the hierarchy", dead.getParent());
        assertSame("replacement must be installed in the container", ((android.widget.FrameLayout) field("container")), replacement.getParent());
        assertEquals("replacement must load the home page", "https://zhuiju.dpdns.org/", Shadows.shadowOf(replacement).getLastLoadedUrl());
        assertTrue(replacement.getSettings().getJavaScriptEnabled());
        assertFalse(replacement.getSettings().getAllowFileAccess());
        assertFalse(replacement.getSettings().getAllowContentAccess());
        assertFalse(replacement.getSettings().getMediaPlaybackRequiresUserGesture());
        assertNotNull("replacement must have a WebViewClient", Shadows.shadowOf(replacement).getWebViewClient());
        assertNotNull("replacement must have a WebChromeClient", Shadows.shadowOf(replacement).getWebChromeClient());
        assertTrue(client.onRenderProcessGone(dead, detail));
        assertSame(replacement, field("webView"));
    }

    @Test @Config(sdk = 23) public void privateFileDeletionWorksOnMinimumSupportedAndroid() throws Exception {
        java.io.File root = new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(), "Downloads");
        assertTrue(root.mkdirs() || root.isDirectory());
        java.io.File saved = new java.io.File(root, "episode.mp4");
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(saved)) { out.write(1); }
        Class<?> worker = Class.forName("org.dpdns.zhuiju.PhoneDownloadWorker");
        assertTrue((boolean) worker.getMethod("deletePrivateFile", android.content.Context.class, String.class, String.class)
                .invoke(null, RuntimeEnvironment.getApplication(), "task", saved.getAbsolutePath()));
        assertFalse(saved.exists());
        java.io.File classes = new java.io.File("build/intermediates/javac/phoneDebug/compilePhoneDebugJavaWithJavac/classes/org/dpdns/zhuiju/PhoneDownloadWorker.class");
        assertTrue("inspect the actual Phone variant bytecode", classes.isFile());
        byte[] bytecode;
        try (java.io.FileInputStream input = new java.io.FileInputStream(classes);
             java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            bytecode = output.toByteArray();
        }
        String constants = new String(bytecode, java.nio.charset.StandardCharsets.ISO_8859_1);
        assertFalse("API 23 worker bytecode must not link java.nio.file.Path", constants.contains("java/nio/file/Path"));
        assertFalse("API 23 worker bytecode must not link java.nio.file.Files", constants.contains("java/nio/file/Files"));
    }

    private WebResourceRequest mainFrameResource(String url){return new WebResourceRequest(){@Override public Uri getUrl(){return Uri.parse(url);}@Override public boolean isForMainFrame(){return true;}@Override public boolean isRedirect(){return false;}@Override public boolean hasGesture(){return false;}@Override public String getMethod(){return "GET";}@Override public Map<String,String> getRequestHeaders(){return Collections.emptyMap();}};}
    private WebResourceRequest resource(String url) {
        return new WebResourceRequest() {
            @Override public Uri getUrl() { return Uri.parse(url); }
            @Override public boolean isForMainFrame() { return false; }
            @Override public boolean isRedirect() { return false; }
            @Override public boolean hasGesture() { return false; }
            @Override public String getMethod() { return "GET"; }
            @Override public Map<String, String> getRequestHeaders() { return Collections.emptyMap(); }
        };
    }
}
