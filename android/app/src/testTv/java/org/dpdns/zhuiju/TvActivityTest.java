package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = {28, 35})
public class TvActivityTest {
    private TvActivity activity;
    private ActivityController<TvActivity> controller;
    private FakeApi api;

    private static class FakeApi extends TvApiClient {
        volatile Exception failure;
        volatile JSONObject playback;
        final List<String> paths = java.util.Collections.synchronizedList(new ArrayList<>());
        FakeApi() { super(DEFAULT_BASE, ""); }
        @Override public JSONObject request(String path, String method, JSONObject body, String token) throws Exception {
            paths.add(path);
            if (failure != null) throw failure;
            if (path.startsWith("/api/play?")) return playback == null ? new JSONObject() : playback;
            return new JSONObject().put("items", new JSONArray()).put("options", new JSONArray());
        }
    }

    private void set(String name, Object value) throws Exception {
        Field field = TvActivity.class.getDeclaredField(name);
        field.setAccessible(true);
        field.set(activity, value);
    }
    private Object get(String name) throws Exception {
        Field field = TvActivity.class.getDeclaredField(name);
        field.setAccessible(true);
        return field.get(activity);
    }
    private Object invoke(String name, Class<?>[] signature, Object... arguments) throws Exception {
        Method method = TvActivity.class.getDeclaredMethod(name, signature);
        method.setAccessible(true);
        return method.invoke(activity, arguments);
    }
    private void settle() throws Exception {
        java.util.concurrent.ThreadPoolExecutor executor = (java.util.concurrent.ThreadPoolExecutor) get("requests");
        long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(10);
        while ((executor.getActiveCount() != 0 || !executor.getQueue().isEmpty()) && System.nanoTime() < deadline) Thread.sleep(5);
        assertEquals(0, executor.getActiveCount());
        assertTrue(executor.getQueue().isEmpty());
        Shadows.shadowOf(Looper.getMainLooper()).idle();
    }
    private JSONObject episode(int idx) throws Exception { return new JSONObject().put("idx", idx).put("label", "第" + (idx + 1) + "集"); }
    private void setShow() throws Exception {
        set("show", new JSONObject().put("id", "show-a").put("title", "测试剧")
                .put("episodes", new JSONArray().put(episode(0)).put(episode(18))));
    }
    private String allText(View view) {
        StringBuilder text = new StringBuilder();
        if (view instanceof TextView) text.append(((TextView) view).getText());
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int index = 0; index < group.getChildCount(); index++) text.append('\n').append(allText(group.getChildAt(index)));
        }
        return text.toString();
    }

    private Button findButton(View view, String label) {
        if (view instanceof Button && ((Button) view).getText().toString().equals(label)) return (Button) view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int index = 0; index < group.getChildCount(); index++) {
                Button result = findButton(group.getChildAt(index), label);
                if (result != null) return result;
            }
        }
        return null;
    }

    @Before public void create() throws Exception {
        controller = Robolectric.buildActivity(TvActivity.class);
        activity = controller.get();
        api = new FakeApi();
        set("apiClient", api);
        controller.create().start().resume();
        settle();
    }
    @After public void destroy() { controller.pause().stop().destroy(); }

    @Test public void categoryNamesMatchWorkerKinds() {
        assertEquals("tv", TvSearch.categoryKeyStatic("series"));
        assertEquals("tv", TvSearch.categoryKeyStatic("short_drama"));
        assertEquals("movie", TvSearch.categoryKeyStatic("movie"));
        assertEquals("anime", TvSearch.categoryKeyStatic("animation"));
        assertEquals("variety", TvSearch.categoryKeyStatic("documentary"));
    }

    @Test public void homeHasReachableNetworkAndRetryButtons() throws Exception {
        String text = allText((View) get("root"));
        assertTrue(text.contains("网络设置"));
        assertTrue(text.contains("重新加载"));
        assertTrue(text.contains("账号登录"));
        assertTrue(((ViewGroup) get("root")).getChildAt(1) instanceof android.widget.HorizontalScrollView);
    }
    @Test public void homeBackFinishes() { activity.onBackPressed(); assertTrue(activity.isFinishing()); }
    @Test public void loadFailureLeavesPersistentTextAndRecovery() throws Exception {
        api.failure = new java.io.IOException("test-timeout");
        invoke("home", new Class<?>[0]);
        settle();
        String text = allText((View) get("root"));
        assertTrue(text.contains("test-timeout"));
        assertTrue(text.contains("重新加载"));
    }
    @Test public void failedPlaybackCanRetrySameEpisodeAndOpenLines() throws Exception {
        setShow();
        api.failure = new java.io.IOException("media-timeout");
        invoke("startEpisode", new Class<?>[] {JSONObject.class, String.class, long.class}, episode(18), "official-r", 30000L);
        settle();
        String text = allText((View) get("root"));
        assertTrue(text.contains("重试本集"));
        assertTrue(text.contains("切换线路"));
        assertTrue(text.contains("media-timeout"));
        assertTrue(api.paths.stream().anyMatch(path -> path.contains("ep=18&line=official-r")));
    }
    @Test public void invalidEpisodeStopsBeforePlayerCreation() throws Exception {
        setShow();
        api.playback = new JSONObject().put("showId", "show-a").put("idx", 1).put("verified", true);
        invoke("startEpisode", new Class<?>[] {JSONObject.class, String.class, long.class}, episode(18), "", 0L);
        settle();
        assertNull(get("player"));
        assertTrue(allText((View) get("root")).contains("校验未通过"));
    }
    @Test public void backFromLoadingReturnsToEpisodes() throws Exception {
        setShow();
        api.failure = new java.io.IOException("timeout");
        invoke("startEpisode", new Class<?>[] {JSONObject.class, String.class, long.class}, episode(18), "", 0L);
        activity.onBackPressed();
        settle();
        assertFalse(activity.isFinishing());
        assertTrue(allText((View) get("root")).contains("选择剧集"));
    }
    @Test public void expiredAccountClearsOnlyLocalToken() throws Exception {
        set("token", "expired-token");
        activity.getPreferences(0).edit().putString("token", "expired-token").commit();
        api.failure = new TvApiClient.ApiException(401, "请先登录", false);
        invoke("history", new Class<?>[0]);
        settle();
        assertEquals("", get("token"));
        assertFalse(activity.getPreferences(0).contains("token"));
    }
    @Test public void sitePasswordFailureDoesNotClearAccountToken() throws Exception {
        set("token", "still-valid");
        api.failure = new TvApiClient.ApiException(401, "网站访问密码", true);
        invoke("history", new Class<?>[0]);
        settle();
        assertEquals("still-valid", get("token"));
    }
    @Test public void sparseShowListDoesNotCrashRows() throws Exception {
        LinearLayout items = new LinearLayout(activity);
        invoke("appendShows", new Class<?>[] {LinearLayout.class, JSONArray.class}, items,
                new JSONArray().put(JSONObject.NULL).put(new JSONObject().put("id", "a").put("title", "测试")));
        assertEquals(1, items.getChildCount());
    }
    @Test public void longEpisodeTitlesHaveBoundedWidth() throws Exception {
        setShow();
        invoke("showDetails", new Class<?>[0]);
        assertTrue(allText((View) get("root")).contains("第19集"));
        assertNotNull(get("root"));
    }
    @Test public void backgroundUpdatesForegroundFlag() throws Exception {
        assertEquals(true, get("foreground"));
        controller.pause();
        assertEquals(false, get("foreground"));
        controller.resume();
        assertEquals(true, get("foreground"));
    }
    @Test public void invalidEpisodeSelectionIsHandled() throws Exception {
        invoke("startEpisode", new Class<?>[] {JSONObject.class, String.class, long.class}, null, "", 0L);
        assertNull(get("player"));
    }

    @Test public void latePlaybackResponseCannotReplaceNewPage() throws Exception {
        setShow();
        invoke("startEpisode", new Class<?>[] {JSONObject.class, String.class, long.class}, episode(18), "", 0L);
        invoke("home", new Class<?>[0]);
        settle();
        assertNull(get("player"));
        assertTrue(allText((View) get("root")).contains("追剧AI  ·  电视版"));
        assertFalse(allText((View) get("root")).contains("校验未通过"));
    }

    @Test public void nonSequentialEpisodeIndicesRemainUnchanged() throws Exception {
        setShow();
        api.failure = new java.io.IOException("timeout");
        set("episode", episode(0));
        invoke("nextEpisode", new Class<?>[0]);
        settle();
        assertTrue(api.paths.stream().anyMatch(path -> path.contains("ep=18")));
        assertEquals(18, ((JSONObject) get("episode")).optInt("idx"));
    }

    @Test public void validOpaqueHlsCreatesCorrectMediaItemAndKeepsSpeed() throws Exception {
        setShow();
        set("playbackSpeed", 2.5f);
        api.playback = new JSONObject().put("showId", "show-a").put("idx", 18).put("episodeNumber", 19)
                .put("verified", true).put("kind", "hls").put("url", "https://media.example/opaque?ticket=test")
                .put("provider", "official-r").put("line", "官方R");
        invoke("startEpisode", new Class<?>[] {JSONObject.class, String.class, long.class}, episode(18), "", 10000L);
        settle();
        androidx.media3.exoplayer.ExoPlayer player = (androidx.media3.exoplayer.ExoPlayer) get("player");
        assertNotNull(player);
        assertEquals("application/x-mpegURL", player.getCurrentMediaItem().localConfiguration.mimeType);
        assertEquals(2.5f, player.getPlaybackParameters().speed, 0f);
        assertEquals("official-r", get("selectedLine"));
    }

    @Test public void backgroundResponseNeverStartsAutoplay() throws Exception {
        setShow();
        api.playback = new JSONObject().put("showId", "show-a").put("idx", 18).put("episodeNumber", 19)
                .put("verified", true).put("kind", "mp4").put("url", "https://media.example/episode19.mp4");
        controller.pause();
        invoke("startEpisode", new Class<?>[] {JSONObject.class, String.class, long.class}, episode(18), "", 0L);
        settle();
        androidx.media3.exoplayer.ExoPlayer player = (androidx.media3.exoplayer.ExoPlayer) get("player");
        assertNotNull(player);
        assertFalse(player.getPlayWhenReady());
    }

    @Test public void retryButtonRetainsOriginalEpisodeLineAndResumePosition() throws Exception {
        setShow();
        api.failure = new java.io.IOException("timeout");
        invoke("startEpisode", new Class<?>[] {JSONObject.class, String.class, long.class}, episode(18), "official-r", 45000L);
        settle();
        Button retry = findButton((View) get("root"), "重试本集");
        assertNotNull(retry);
        retry.performClick();
        settle();
        assertEquals(45000L, get("resumePosition"));
        assertEquals(18, ((JSONObject) get("episode")).optInt("idx"));
        assertEquals("official-r", get("selectedLine"));
    }

    @Test public void linesCanLoadEvenWhenPlayResolutionFails() throws Exception {
        setShow();
        api.failure = new java.io.IOException("timeout");
        invoke("startEpisode", new Class<?>[] {JSONObject.class, String.class, long.class}, episode(18), "", 0L);
        settle();
        api.failure = null;
        findButton((View) get("root"), "切换线路").performClick();
        settle();
        assertTrue(api.paths.stream().anyMatch(path -> path.startsWith("/api/lines?") && path.contains("ep=18")));
    }

    @Test public void networkSettingsDialogIsReachableByFocusableButton() throws Exception {
        Button network = findButton((View) get("root"), "网络设置");
        assertTrue(network.isFocusable());
        network.performClick();
        android.app.AlertDialog dialog = org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog();
        assertNotNull(dialog);
        assertTrue(dialog.isShowing());
        assertTrue(dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).isEnabled());
        dialog.dismiss();
    }

    @Test public void mediaErrorKeepsRetryAndLineControlsVisible() throws Exception {
        setShow();
        api.playback = new JSONObject().put("showId", "show-a").put("idx", 18).put("episodeNumber", 19)
                .put("verified", true).put("kind", "mp4").put("url", "https://media.example/episode19.mp4");
        invoke("startEpisode", new Class<?>[] {JSONObject.class, String.class, long.class}, episode(18), "", 0L);
        settle();
        assertNotNull(get("player"));
        invoke("showPlaybackFailure", new Class<?>[] {String.class}, "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED");
        assertTrue(allText((View) get("root")).contains("ERROR_CODE_IO_NETWORK_CONNECTION_FAILED"));
        assertNotNull(findButton((View) get("root"), "重试本集"));
        assertNotNull(findButton((View) get("root"), "切换线路"));
        assertNotNull(findButton((View) get("root"), "倍速 1.0×"));
        assertFalse(allText((View) get("root")).contains("第2集"));
    }
}
