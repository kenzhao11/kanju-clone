package org.dpdns.zhuiju;

import static org.junit.Assert.*;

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
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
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

    @Test public void backAtRootFinishesActivity() {
        activity.onBackPressed();
        assertTrue(activity.isFinishing());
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

    @Test public void fullscreenHasSpeedControlAndCleansItUpOnExit() throws Exception {
        chrome.onShowCustomView(new View(activity), () -> { });
        assertNotNull(field("fullscreenSpeed"));
        chrome.onHideCustomView();
        assertNull(field("fullscreenSpeed"));
    }

    @Test public void fullscreenSpeedUpdatesWebPreferenceAndCurrentVideo() throws Exception {
        webView.loadUrl("https://zhuiju.dpdns.org/player/?id=test");
        java.lang.reflect.Method method = PhoneActivity.class.getDeclaredMethod("setPlaybackSpeed", float.class);
        method.setAccessible(true);
        method.invoke(activity, 2.5f);
        String script = Shadows.shadowOf(webView).getLastEvaluatedJavascript();
        assertTrue(script.contains("var speed=2.5"));
        assertTrue(script.contains("kj-speed"));
        assertTrue(script.contains("button.click()"));
        assertTrue(script.contains("video.playbackRate=speed"));
    }

    @Test public void nativeSpeedControlDoesNotInjectIntoExternalPage() throws Exception {
        webView.loadUrl("https://attacker.example/");
        java.lang.reflect.Method method = PhoneActivity.class.getDeclaredMethod("setPlaybackSpeed", float.class);
        method.setAccessible(true);
        method.invoke(activity, 3f);
        assertNull(Shadows.shadowOf(webView).getLastEvaluatedJavascript());
    }

    @Test public void integerSpeedsMatchWebsiteButtonValues() throws Exception {
        webView.loadUrl("https://zhuiju.dpdns.org/player/?id=test");
        java.lang.reflect.Method method = PhoneActivity.class.getDeclaredMethod("setPlaybackSpeed", float.class);
        method.setAccessible(true);
        method.invoke(activity, 2f);
        assertTrue(Shadows.shadowOf(webView).getLastEvaluatedJavascript().contains("var speed=2;"));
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

    @Test public void fileAndContentAccessAreDisabled() {
        assertFalse(webView.getSettings().getAllowFileAccess());
        assertFalse(webView.getSettings().getAllowContentAccess());
        assertFalse(webView.getSettings().getMediaPlaybackRequiresUserGesture());
    }

    @Test public void pauseStopsAudioAndVideo() {
        activity.onPause();
        assertTrue(Shadows.shadowOf(webView).getLastEvaluatedJavascript().contains("media.pause()"));
    }

    @Test public void destroyClosesFullscreenAndRestoresCallback() {
        AtomicInteger hidden = new AtomicInteger();
        chrome.onShowCustomView(new View(activity), hidden::incrementAndGet);
        activity.onDestroy();
        assertEquals(1, hidden.get());
    }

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
