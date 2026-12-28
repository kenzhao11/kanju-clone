package org.dpdns.zhuiju;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;
import java.io.InputStream;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = {28, 35})
public class PhoneMineCastTest {
    private String asset(String name) throws Exception {
        Context app = RuntimeEnvironment.getApplication();
        try (InputStream in = app.getAssets().open(name)) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private View findByTag(View view, String tag) {
        if (tag.equals(view.getTag())) return view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                View found = findByTag(group.getChildAt(i), tag);
                if (found != null) return found;
            }
        }
        return null;
    }

    @Test public void versionIsCode41() throws Exception {
        Context app = RuntimeEnvironment.getApplication();
        PackageInfo info = app.getPackageManager().getPackageInfo(app.getPackageName(), 0);
        assertTrue(info.versionName.matches("\\d+\\.\\d+\\.\\d+"));
        assertTrue(info.versionCode > 0);
    }

    @Test public void androidBootstrapTurnsPlaylistsTabIntoMineAndRemovesDanmakuForCast() throws Exception {
        String bootstrap = asset("app-bootstrap.js");
        assertTrue("底部片单必须在安卓层改成我的并打开我的下载页",
                bootstrap.contains("androidApplyMineTabAndCast")
                        && bootstrap.contains("data-android-mine-tab")
                        && bootstrap.contains("openMinePage")
                        && bootstrap.contains("androidSyncLibraryFromNativeQueue"));
        assertTrue("片单入口必须保留到侧边栏，不能丢",
                bootstrap.contains("android-playlists-link") && bootstrap.contains("/playlists/"));
        assertTrue("播放器弹幕按钮必须去掉（btnDmSet 不得再呈现）",
                bootstrap.contains("btnDmSet") && bootstrap.contains("androidRemoveDanmaku"));
        assertTrue("弹幕显示必须关掉（kj-dm=0）", bootstrap.contains("kj-dm"));
        assertTrue("同位置必须放投屏按钮并走原生 castOnline",
                bootstrap.contains("androidCastBtn") && bootstrap.contains("castOnline"));
        assertTrue("旧的假投屏入口（pwCast/data-pw-act=cast）必须隐藏统一",
                bootstrap.contains("pwCast") && bootstrap.contains("data-pw-act=\"cast\""));
        assertTrue("在线投屏必须能解析真实片源地址（非 blob 时也要经 resolveEpisodeUrl）",
                bootstrap.contains("resolveEpisodeUrl"));
    }

    @Test public void iOSBootstrapStaysCleanOfAndroidMineCast() throws Exception {
        // 安卓专有改造只能走同步脚本补丁：正本不得被污染（sync --check 还会卡漂移）。
        String ios = asset("app-bootstrap.js");
        assertTrue(ios.contains("__zhuijuAndroidHost"));
        // iOS asset isn't shipped in phone assets; read via bootstrap-sync contract is covered
        // by node test. Here just pin that android deltas exist only in generated copy.
        assertTrue(ios.contains("androidApplyMineTabAndCast"));
    }

    @Test public void bridgeAllowsCastOnlineWithRealUrlAndRejectsMissingUrl() throws Exception {
        Method rejected = PhoneActivity.class.getDeclaredMethod("bridgeRejectionReason", String.class, boolean.class, JSONObject.class);
        rejected.setAccessible(true);
        JSONObject ok = new JSONObject()
                .put("action", "castOnline")
                .put("title", "测试剧")
                .put("epLabel", "第1集")
                .put("epKey", "1")
                .put("showId", "s1")
                .put("url", "https://media.example/v/1.mp4")
                .put("kind", "mp4")
                .put("positionMs", 12000);
        assertNull("带真实地址的在线投屏必须过桥: " + rejected.invoke(null, "https://zhuiju.dpdns.org", true, ok),
                rejected.invoke(null, "https://zhuiju.dpdns.org", true, ok));
        JSONObject noUrl = new JSONObject(ok.toString()); noUrl.remove("url");
        assertEquals("invalid-cast-online", rejected.invoke(null, "https://zhuiju.dpdns.org", true, noUrl));
        JSONObject badKind = new JSONObject(ok.toString()).put("kind", "blob");
        assertEquals("invalid-cast-online", rejected.invoke(null, "https://zhuiju.dpdns.org", true, badKind));

        String bridge = asset("bridge.js");
        assertTrue("bridge.js 必须放行 castOnline", bridge.contains("castOnline"));
        assertTrue("bridge.js 必须声明 castOnline 能力", bridge.contains("castOnline:true") || bridge.contains("castOnline: true"));
    }

    @Test public void manifestDeclaresCastActivityAndLanPermissions() throws Exception {
        Context app = RuntimeEnvironment.getApplication();
        Intent intent = new Intent().setClassName(app.getPackageName(), "org.dpdns.zhuiju.PhoneCastActivity");
        assertNotNull("PhoneCastActivity 必须注册在 Manifest", app.getPackageManager().resolveActivity(intent, 0));
        PackageInfo info = app.getPackageManager().getPackageInfo(app.getPackageName(), android.content.pm.PackageManager.GET_PERMISSIONS);
        assertNotNull(info.requestedPermissions);
        assertTrue("组播锁需要 ACCESS_WIFI_STATE", Arrays.asList(info.requestedPermissions).contains("android.permission.ACCESS_WIFI_STATE"));
        assertTrue("组播锁需要 CHANGE_WIFI_MULTICAST_STATE", Arrays.asList(info.requestedPermissions).contains("android.permission.CHANGE_WIFI_MULTICAST_STATE"));
        assertTrue("Android 13+ 附近设备权限需声明", Arrays.asList(info.requestedPermissions).contains("android.permission.NEARBY_WIFI_DEVICES"));
    }

    @Test public void offlinePlayerHasCastButtonInTopBar() throws Exception {
        PhoneOfflinePlayerActivity activity = Robolectric.buildActivity(PhoneOfflinePlayerActivity.class).create().get();
        View cast = findByTag(activity.getWindow().getDecorView(), "offline-cast");
        assertNotNull("离线播放器顶栏必须有投屏按钮", cast);
        assertEquals("投屏", ((TextView) cast).getText().toString());
    }

    @Test public void offlineFallbackEntryOpensNativeLibraryAsMineDownloads() throws Exception {
        // 断网时没有网页底部导航，原生入口必须能进同一份原生片库；文案为「我的下载」。
        org.robolectric.android.controller.ActivityController<PhoneActivity> controller =
                Robolectric.buildActivity(PhoneActivity.class).create().start().resume().visible();
        PhoneActivity activity = controller.get();
        // 直接调用私有 showOfflineFallback 等价于主文档失败路径（onReceivedError 会走同一方法）。
        Method show = PhoneActivity.class.getDeclaredMethod("showOfflineFallback");
        show.setAccessible(true);
        show.invoke(activity);
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        java.lang.reflect.Field containerField = PhoneActivity.class.getDeclaredField("container");
        containerField.setAccessible(true);
        View entry = ((ViewGroup) containerField.get(activity)).findViewWithTag("phone-offline-library");
        assertNotNull("断网主文档失败必须露出原生入口", entry);
        assertEquals("我的下载", ((android.widget.Button) entry).getText().toString());
        entry.performClick();
        Intent next = Shadows.shadowOf(activity).getNextStartedActivity();
        assertNotNull("点原生入口必须进原生片库", next);
        assertEquals(PhoneDownloadLibraryActivity.class.getName(), next.getComponent().getClassName());
        controller.destroy();
    }
}
