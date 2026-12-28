package org.dpdns.zhuiju;

import static org.junit.Assert.*;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.provider.Settings;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowAlertDialog;

/**
 * code43 S20 真机验收返修（0.1.32/code43）：
 * 前台服务、通知、WakeLock、WifiLock 都生效，但 App 电池为「受限」时，
 * 三星 FreecessController 会在锁屏约 5 秒后冻结进程并 disable WakeLock，投屏断流。
 * 修复：开始投屏前检查 ActivityManager.isBackgroundRestricted() 与
 * PowerManager.isIgnoringBatteryOptimizations()，任一不满足弹中文提示，
 * 可去系统设置或选择「仍然投屏」；「我的」/设置里保留再次打开的入口。
 * 本类只新增，不改旧测试断言。
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class PhoneCastBatteryTest {
    private static final String MESSAGE = "锁屏后投屏会被系统杀掉，请把阿噗影视的电池设为不受限制";

    private static Class<?> guardType() throws Exception {
        try {
            return Class.forName("org.dpdns.zhuiju.PhoneCastBatteryGuard");
        } catch (ClassNotFoundException e) {
            fail("PhoneCastBatteryGuard must exist to check battery restriction before casting");
            return null;
        }
    }

    private static void setGuardState(Boolean restricted, Boolean ignoring) throws Exception {
        Method m = guardType().getDeclaredMethod("setTestStateForTests", Boolean.class, Boolean.class);
        m.setAccessible(true);
        m.invoke(null, restricted, ignoring);
    }

    private static boolean needsPrompt(boolean restricted, boolean ignoring) throws Exception {
        Method m = guardType().getDeclaredMethod("needsPrompt", boolean.class, boolean.class);
        m.setAccessible(true);
        return (Boolean) m.invoke(null, restricted, ignoring);
    }

    @After public void resetGuard() {
        try { setGuardState(null, null); } catch (Throwable ignored) { }
    }

    private Intent onlineIntent() {
        Context app = RuntimeEnvironment.getApplication();
        return new Intent(app, PhoneCastActivity.class)
                .putExtra("mode", "online")
                .putExtra("title", "测试剧")
                .putExtra("showId", "show-1")
                .putExtra("line", "1080P")
                .putExtra("epKey", "1")
                .putExtra("epLabel", "第1集")
                .putExtra("url", "https://example.com/v.mp4")
                .putExtra("kind", "mp4")
                .putExtra("positionMs", 0L);
    }

    @Test public void backgroundRestrictionOrBatteryWhitelistMissingNeedsPrompt() throws Exception {
        assertTrue("后台受限必须提示", needsPrompt(true, true));
        assertTrue("未加入电池优化白名单必须提示", needsPrompt(false, false));
        assertTrue("两项都不满足必须提示", needsPrompt(true, false));
        assertFalse("不受限且已忽略电池优化才不提示", needsPrompt(false, true));
    }

    @Test public void castPageShowsChineseBatteryWarningAndStillCastContinues() throws Exception {
        setGuardState(true, true);
        ActivityController<PhoneCastActivity> controller =
                Robolectric.buildActivity(PhoneCastActivity.class, onlineIntent()).create();
        try {
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            assertNotNull("开始投屏前必须检查电池限制并弹出中文提示", dialog);
            assertEquals(MESSAGE, Shadows.shadowOf(dialog).getMessage().toString());
            assertEquals("去设置", dialog.getButton(AlertDialog.BUTTON_POSITIVE).getText().toString());
            assertEquals("仍然投屏", dialog.getButton(AlertDialog.BUTTON_NEGATIVE).getText().toString());
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).performClick();
            assertFalse("用户可以选「仍然投屏」，不强制退出", controller.get().isFinishing());
            assertNull("仍然投屏不应打开系统设置", Shadows.shadowOf(controller.get()).getNextStartedActivity());
        } finally {
            controller.destroy();
        }
    }

    @Test public void batterySettingsButtonOpensRequestIgnoreBatteryOptimizations() throws Exception {
        setGuardState(true, true);
        ActivityController<PhoneCastActivity> controller =
                Robolectric.buildActivity(PhoneCastActivity.class, onlineIntent()).create();
        try {
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            assertNotNull(dialog);
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
            Intent started = Shadows.shadowOf(controller.get()).getNextStartedActivity();
            assertNotNull("点「去设置」必须跳转系统电池设置", started);
            assertEquals(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, started.getAction());
            assertEquals("package:" + controller.get().getPackageName(), started.getData().toString());
        } finally {
            controller.destroy();
        }
    }

    public static class FallbackActivity extends Activity {
        final List<Intent> started = new ArrayList<>();
        @Override public void startActivity(Intent intent) {
            if (Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS.equals(intent.getAction())) {
                throw new android.content.ActivityNotFoundException("no battery optimization settings");
            }
            started.add(intent);
        }
    }

    @Test public void batterySettingsFallsBackToAppDetailsWhenRequestIntentUnavailable() throws Exception {
        FallbackActivity activity = Robolectric.buildActivity(FallbackActivity.class).create().get();
        Method open = guardType().getDeclaredMethod("openSettings", Activity.class);
        open.setAccessible(true);
        open.invoke(null, activity);
        assertEquals("请求忽略电池优化不可用时必须退回本应用详情页", 1, activity.started.size());
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, activity.started.get(0).getAction());
        assertEquals("package:" + activity.getPackageName(), activity.started.get(0).getData().toString());
    }

    @Test public void batterySettingsEntryExistsInMineAndSettingsAndBridgeActionIsAccepted() throws Exception {
        Context app = RuntimeEnvironment.getApplication();
        String bootstrap;
        try (java.io.InputStream in = app.getAssets().open("app-bootstrap.js")) {
            bootstrap = new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        }
        assertTrue("「我的」/设置里必须有投屏电池设置入口",
                bootstrap.contains("open-battery-settings")
                        && bootstrap.contains("androidBatterySettingsRow")
                        && bootstrap.contains("androidBatteryMineRow"));
        assertTrue("入口必须调用 openBatterySettings 原生动作", bootstrap.contains("openBatterySettings"));
        String bridge;
        try (java.io.InputStream in = app.getAssets().open("bridge.js")) {
            bridge = new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        }
        assertTrue("bridge.js 必须放行 openBatterySettings", bridge.contains("openBatterySettings"));
        Method rejected = PhoneActivity.class.getDeclaredMethod(
                "bridgeRejectionReason", String.class, boolean.class, JSONObject.class);
        rejected.setAccessible(true);
        JSONObject payload = new JSONObject().put("action", "openBatterySettings");
        assertNull(rejected.invoke(null, "https://zhuiju.dpdns.org", true, payload));
        PackageInfo info = app.getPackageManager().getPackageInfo(
                app.getPackageName(), PackageManager.GET_PERMISSIONS);
        assertTrue("请求忽略电池优化必须声明权限",
                java.util.Arrays.asList(info.requestedPermissions)
                        .contains("android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"));
    }

    @Test public void phoneAppLabelAndDownloadNotificationUseApuBranding() throws Exception {
        Context app = RuntimeEnvironment.getApplication();
        String label = app.getApplicationInfo().loadLabel(app.getPackageManager()).toString();
        assertEquals("阿噗影视", label);
        org.robolectric.android.controller.ServiceController<PhoneDownloadService> controller =
                Robolectric.buildService(PhoneDownloadService.class).create();
        try {
            android.app.Notification notification = Shadows.shadowOf(
                    (android.app.NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE))
                    .getNotification(3019);
            assertNotNull("下载服务必须发布前台通知", notification);
            assertEquals("阿噗影视下载",
                    notification.extras.getCharSequence(android.app.Notification.EXTRA_TITLE).toString());
        } finally {
            controller.destroy();
        }
    }
}
