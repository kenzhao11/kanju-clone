package org.dpdns.zhuiju;

import android.content.Context;
import android.hardware.display.DisplayManager;
import android.view.Display;

/**
 * 系统镜像/外接显示（手机投屏到电视/电脑走系统无线显示，没有 App 内投屏代码）检测。
 * 只要存在非默认显示（无线显示/外接）或 Presentation 显示，就判定为投屏中：
 * 这段时间播放器必须保持常亮、进后台/锁屏不得自动暂停，否则手机一熄屏
 * Activity onStop 暂停，电视/电脑端镜像随之断掉（REG-046）。
 */
final class PhoneCastDisplay {
    private static volatile Boolean mirroringForTests;

    private PhoneCastDisplay() { }

    static void setMirroringForTests(Boolean value) { mirroringForTests = value; }

    static boolean hasMirroringOrExternalDisplay(Context context) {
        Boolean override = mirroringForTests;
        if (override != null) return override;
        try {
            DisplayManager manager = (DisplayManager) context.getSystemService(Context.DISPLAY_SERVICE);
            if (manager == null) return false;
            Display[] displays = manager.getDisplays();
            int[] ids = new int[displays.length];
            for (int i = 0; i < displays.length; i++) ids[i] = displays[i].getDisplayId();
            int presentation = 0;
            try { presentation = manager.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION).length; }
            catch (RuntimeException ignored) { }
            return hasMirroringDisplay(ids, presentation);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    static boolean hasMirroringDisplay(int[] displayIds, int presentationCount) {
        if (presentationCount > 0) return true;
        if (displayIds == null) return false;
        for (int id : displayIds) if (id != Display.DEFAULT_DISPLAY) return true;
        return false;
    }

    /** 播放中进后台：投屏时不暂停（保镜像不断），不投屏时保持旧行为暂停并保存进度。 */
    static boolean shouldPauseOnStop(boolean playing, boolean casting) {
        return playing && !casting;
    }
}
