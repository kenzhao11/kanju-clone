package org.dpdns.zhuiju;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.widget.Toast;

/**
 * code43 S20 真机验收返修：三星 FreecessController 在 App 电池为「受限」时，
 * 锁屏约 5 秒后冻结进程并 disable WakeLock，即使前台服务/通知/WakeLock/WifiLock 都生效，
 * 投屏也会断流。开始投屏前检查后台受限与电池优化白名单；任一不满足就提示用户
 * 去系统设置把阿噗影视的电池设为不受限制，但允许选择「仍然投屏」，不强制。
 */
final class PhoneCastBatteryGuard {
    static final String MESSAGE = "锁屏后投屏会被系统杀掉，请把阿噗影视的电池设为不受限制";
    static final String SETTINGS_BUTTON = "去设置";
    static final String CONTINUE_BUTTON = "仍然投屏";

    /** 测试缝：非空时覆盖系统查询，避免 Robolectric 影子没有这些系统状态。 */
    private static Boolean testBackgroundRestricted;
    private static Boolean testIgnoringBatteryOptimizations;

    private PhoneCastBatteryGuard() { }

    static void setTestStateForTests(Boolean backgroundRestricted, Boolean ignoringBatteryOptimizations) {
        testBackgroundRestricted = backgroundRestricted;
        testIgnoringBatteryOptimizations = ignoringBatteryOptimizations;
    }

    static boolean needsPrompt(boolean backgroundRestricted, boolean ignoringBatteryOptimizations) {
        return backgroundRestricted || !ignoringBatteryOptimizations;
    }

    static boolean needsPrompt(Context context) {
        if (context == null) return false;
        boolean restricted;
        if (testBackgroundRestricted != null) {
            restricted = testBackgroundRestricted;
        } else {
            restricted = false;
            if (Build.VERSION.SDK_INT >= 28) {
                ActivityManager am = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
                restricted = am != null && am.isBackgroundRestricted();
            }
        }
        boolean ignoring;
        if (testIgnoringBatteryOptimizations != null) {
            ignoring = testIgnoringBatteryOptimizations;
        } else {
            ignoring = false;
            if (Build.VERSION.SDK_INT >= 23) {
                PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
                ignoring = pm != null && pm.isIgnoringBatteryOptimizations(context.getPackageName());
            }
        }
        return needsPrompt(restricted, ignoring);
    }

    static Intent requestIgnoreIntent(Context context) {
        return new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + context.getPackageName()));
    }

    static Intent appDetailsIntent(Context context) {
        return new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + context.getPackageName()));
    }

    /** 打开电池设置；ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS 不可用时退回本应用详情页。 */
    static boolean openSettings(Activity activity) {
        if (activity == null) return false;
        try {
            activity.startActivity(requestIgnoreIntent(activity));
            return true;
        } catch (RuntimeException unavailable) {
            try {
                activity.startActivity(appDetailsIntent(activity));
                return true;
            } catch (RuntimeException ignored) {
                try {
                    Toast.makeText(activity,
                            "无法打开电池设置，请在系统设置里把阿噗影视的电池设为不受限制",
                            Toast.LENGTH_LONG).show();
                } catch (RuntimeException ignoredToast) { }
                return false;
            }
        }
    }
}
