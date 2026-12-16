package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.*;
import android.view.*;
import android.webkit.WebView;
import java.io.File;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.file.Files;
import org.json.*;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.*;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowPowerManager;

/**
 * 投屏保活回归（0.1.31/code42，REG-046，只新增不改旧测试）：
 * 离线/在线播放中保持屏幕常亮；检测到系统镜像/外接显示（投屏）时，
 * Activity 进后台/锁屏不要自动暂停，且持 PARTIAL_WAKE_LOCK 让解码继续；
 * 不投屏时保持旧行为（后台暂停、暂停后屏幕按系统时间熄灭）。
 * 新类/新字段走反射取用，旧代码上以断言红而不是编译红呈现。
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class PhoneCastKeepAwakeTest {
    private Context context;
    private PhoneDownloadQueue queue;

    @Before public void setup() throws Exception {
        java.lang.reflect.Field cache = androidx.core.content.FileProvider.class.getDeclaredField("sCache");
        cache.setAccessible(true);
        ((java.util.Map<?, ?>) cache.get(null)).clear();
        context = RuntimeEnvironment.getApplication();
        context.deleteDatabase("phone-downloads.db");
        queue = new PhoneDownloadQueue(context, false);
        try { setCastSeam(null); } catch (AssertionError | Exception ignored) { /* 旧代码无 seam 时由各用例断言红 */ }
    }
    @After public void close() {
        PhoneOfflinePlayerActivity.setEngineFactoryForTests(null);
        try { setCastSeam(null); } catch (AssertionError | Exception ignored) { }
        queue.close();
    }

    private static Class<?> castType() throws Exception {
        try { return Class.forName("org.dpdns.zhuiju.PhoneCastDisplay"); }
        catch (ClassNotFoundException e) { fail("PhoneCastDisplay must exist for cast keep-awake detection"); return null; }
    }
    private static void setCastSeam(Boolean value) throws Exception {
        Method m = castType().getDeclaredMethod("setMirroringForTests", Boolean.class);
        m.setAccessible(true);
        m.invoke(null, value);
    }
    private static boolean invokeBool(String name, Class<?>[] types, Object... args) throws Exception {
        Method m = castType().getDeclaredMethod(name, types);
        m.setAccessible(true);
        return (Boolean) m.invoke(null, args);
    }

    @Test public void mirroringDetectionFlagsNonDefaultAndPresentationDisplaysOnly() throws Exception {
        assertFalse(invokeBool("hasMirroringDisplay", new Class<?>[]{int[].class, int.class}, new int[]{0}, 0));
        assertFalse(invokeBool("hasMirroringDisplay", new Class<?>[]{int[].class, int.class}, new int[0], 0));
        assertTrue("a second (wifi/external) display means mirroring/casting",
                invokeBool("hasMirroringDisplay", new Class<?>[]{int[].class, int.class}, new int[]{0, 2}, 0));
        assertTrue("a presentation display means casting even with only the default id listed",
                invokeBool("hasMirroringDisplay", new Class<?>[]{int[].class, int.class}, new int[]{0}, 1));
    }

    @Test public void backgroundPausesOnlyWhenPlayingAndNotCasting() throws Exception {
        assertTrue(invokeBool("shouldPauseOnStop", new Class<?>[]{boolean.class, boolean.class}, true, false));
        assertFalse("casting must not auto-pause on background/lock",
                invokeBool("shouldPauseOnStop", new Class<?>[]{boolean.class, boolean.class}, true, true));
        assertFalse(invokeBool("shouldPauseOnStop", new Class<?>[]{boolean.class, boolean.class}, false, false));
        assertFalse(invokeBool("shouldPauseOnStop", new Class<?>[]{boolean.class, boolean.class}, false, true));
    }

    private JSONObject done(String show, String ep) throws Exception {
        JSONObject item = queue.enqueue(new JSONObject().put("showId", show).put("epKey", ep)
                .put("title", "投屏保活测试剧").put("epLabel", "第" + ep + "集")
                .put("url", "https://media.example/a.mp4").put("kind", "mp4").put("verified", true));
        JSONArray claimed = queue.claim();
        long gen = 0;
        for (int i = 0; i < claimed.length(); i++)
            if (item.getString("id").equals(claimed.getJSONObject(i).getString("id"))) gen = claimed.getJSONObject(i).getLong("generation");
        File root = new File(context.getFilesDir(), "Downloads");
        assertTrue(root.mkdirs() || root.isDirectory());
        File f = new File(root, item.getString("id") + ".mp4");
        Files.write(f.toPath(), new byte[]{1, 2, 3});
        assertTrue(queue.complete(item.getString("id"), gen, f.getAbsolutePath(), 3));
        return new JSONObject(item.toString()).put("path", f.getAbsolutePath()).put("status", "done");
    }

    static class FakeEngine implements PhoneOfflinePlayerActivity.Engine {
        String id; long position, duration = 120000; float speed; boolean playing, released;
        public void load(JSONObject item, long p) { id = item.optString("id"); position = p; }
        public void play() { playing = true; }
        public void pause() { playing = false; }
        public void seek(long p) { position = p; }
        public void speed(float s) { speed = s; }
        public long position() { return position; }
        public long duration() { return duration; }
        public boolean playing() { return playing; }
        public void release() { released = true; }
    }

    private org.robolectric.android.controller.ActivityController<PhoneOfflinePlayerActivity> launch(JSONObject item, FakeEngine fake) throws Exception {
        PhoneOfflinePlayerActivity.setEngineFactoryForTests((owner, view) -> fake);
        return Robolectric.buildActivity(PhoneOfflinePlayerActivity.class,
                new Intent(context, PhoneOfflinePlayerActivity.class).putExtra("id", item.getString("id"))).setup();
    }
    private View tagged(android.app.Activity a, String tag) { return a.findViewById(android.R.id.content).findViewWithTag(tag); }
    private static boolean keepScreenOn(android.app.Activity a) {
        return (a.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0;
    }

    @Test public void offlinePlayingKeepsScreenOnAndPauseReleasesIt() throws Exception {
        JSONObject item = done("keepawake", "1");
        FakeEngine fake = new FakeEngine();
        var c = launch(item, fake);
        try {
            assertTrue(fake.playing);
            assertTrue("playing must hold FLAG_KEEP_SCREEN_ON so a 30s auto-lock cannot pause casting/mirror playback",
                    keepScreenOn(c.get()));
            tagged(c.get(), "offline-play").performClick();
            assertFalse(fake.playing);
            assertFalse("pause must release keep-screen-on so the screen can sleep on the system timeout",
                    keepScreenOn(c.get()));
            tagged(c.get(), "offline-play").performClick();
            assertTrue(fake.playing);
            assertTrue(keepScreenOn(c.get()));
        } finally { c.pause().stop().destroy(); }
    }

    @Test public void offlineEndedAtLastEpisodeReleasesKeepScreenOn() throws Exception {
        JSONObject item = done("keepawake-end", "1");
        FakeEngine fake = new FakeEngine();
        var c = launch(item, fake);
        try {
            assertTrue(keepScreenOn(c.get()));
            c.get().playbackEnded();
            assertFalse(fake.playing);
            assertFalse("播完必须去掉常亮", keepScreenOn(c.get()));
        } finally { c.pause().stop().destroy(); }
    }

    @Test public void offlineBackgroundWhileCastingKeepsPlayingAndHoldsWakeLock() throws Exception {
        JSONObject item = done("keepawake-cast", "1");
        FakeEngine fake = new FakeEngine();
        setCastSeam(Boolean.TRUE);
        var c = launch(item, fake);
        try {
            assertTrue(fake.playing);
            c.pause().stop();
            assertTrue("投屏中进后台/锁屏不得自动暂停（onStop pause 会断镜像）", fake.playing);
            android.os.PowerManager.WakeLock wl = ShadowPowerManager.getLatestWakeLock();
            assertNotNull("casting+playing must acquire a wake lock", wl);
            assertTrue("casting+playing in background must hold a partial wake lock so decoding continues with screen off", wl.isHeld());
        } finally {
            setCastSeam(null);
            c.destroy();
        }
    }

    @Test public void playbackActiveBridgeAcceptedOnlyFromTrustedMainFrameWithBoolean() throws Exception {
        Method accept = PhoneActivity.class.getDeclaredMethod("isAcceptedBridgeMessage", String.class, boolean.class, JSONObject.class);
        accept.setAccessible(true);
        JSONObject ok = new JSONObject().put("action", "playbackActive").put("playing", true);
        assertEquals(true, accept.invoke(null, "https://zhuiju.dpdns.org", true, ok));
        assertEquals(false, accept.invoke(null, "https://evil.example", true, ok));
        assertEquals(false, accept.invoke(null, "https://zhuiju.dpdns.org", false, ok));
        assertEquals(false, accept.invoke(null, "https://zhuiju.dpdns.org", true,
                new JSONObject().put("action", "playbackActive")));
        assertEquals(false, accept.invoke(null, "https://zhuiju.dpdns.org", true,
                new JSONObject().put("action", "playbackActive").put("playing", "yes")));
        assertEquals(true, accept.invoke(null, "https://zhuiju.dpdns.org", true,
                new JSONObject().put("action", "playbackActive").put("playing", false)));
    }

    @Test public void onlinePauseWhileCastingDoesNotPauseWebMedia() throws Exception {
        var controller = Robolectric.buildActivity(PhoneActivity.class).create();
        try {
            PhoneActivity activity = controller.get();
            Field f = PhoneActivity.class.getDeclaredField("webView");
            f.setAccessible(true);
            WebView webView = (WebView) f.get(activity);
            Field playing = PhoneActivity.class.getDeclaredField("webMediaPlaying");
            playing.setAccessible(true);
            playing.setBoolean(activity, true);
            setCastSeam(Boolean.TRUE);
            activity.onPause();
            String js = Shadows.shadowOf(webView).getLastEvaluatedJavascript();
            assertTrue("投屏中在线播放 onPause 不得暂停 WebView 媒体，实际 JS: " + js,
                    js == null || !js.contains("media.pause()"));
        } finally {
            setCastSeam(null);
            controller.pause().stop().destroy();
        }
    }
}
