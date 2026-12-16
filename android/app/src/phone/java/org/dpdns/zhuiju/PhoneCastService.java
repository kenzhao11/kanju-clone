package org.dpdns.zhuiju;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * DLNA 投屏保活前台服务（REG-047）：CastHttpServer 不再只挂在 PhoneCastActivity 上。
 * 投屏连接成功后由本服务托管服务器，持有 PARTIAL_WAKE_LOCK 与高性能 WifiLock 并发常驻通知，
 * 手机锁屏、切后台、离开/被回收投屏页都不停流；只有用户在通知或投屏页点「停止/退出投屏」
 * （ACTION_STOP）才停服务器、放锁、撤通知。安全校验仍在 CastHttpServer 内（token/Range/SSRF），本服务不碰。
 */
public final class PhoneCastService extends Service {
    static final String ACTION_START = "org.dpdns.zhuiju.CAST_START";
    static final String ACTION_STOP = "org.dpdns.zhuiju.CAST_STOP";
    private static final int NOTIFICATION_ID = 4125;
    private static final String CHANNEL_ID = "zhuiju_cast";
    /** WakeLock 的安全上限：误泄漏时最久持有 6 小时后自动放，不会无限耗电。 */
    private static final long WAKE_LOCK_MAX_MS = 6L * 60 * 60 * 1000;

    private static volatile PhoneCastService instance;
    private static volatile CastHttpServer activeServer;
    private static volatile DlnaDevice.Info activeDevice;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    static CastHttpServer currentServer() {
        return activeServer;
    }

    /** 测试缝：两把锁是否都持有（Robolectric 的 WifiLock 影子没有对外查询口）。 */
    static boolean locksHeldForTest() {
        PhoneCastService service = instance;
        return service != null && service.wakeLock != null && service.wakeLock.isHeld()
                && service.wifiLock != null && service.wifiLock.isHeld();
    }

    /** 连接/切换集成功后调用：登记当前服务器并启动（已在跑则只更新托管对象与通知）。 */
    static void start(Context context, CastHttpServer server, DlnaDevice.Info device) {
        activeServer = server;
        activeDevice = device;
        Intent intent = new Intent(context, PhoneCastService.class).setAction(ACTION_START);
        try {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
        } catch (RuntimeException ignored) {
            // 前台服务启动被系统拒绝时投屏本身仍在走普通路径；锁由服务起来后再持有。
        }
    }

    /** 用户停止/退出投屏时调用：服务收到后停服务器、放锁、撤通知。 */
    static void stop(Context context) {
        Intent intent = new Intent(context, PhoneCastService.class).setAction(ACTION_STOP);
        try {
            context.startService(intent);
        } catch (RuntimeException ignored) {
            shutdownStatics();
        }
    }

    private static void shutdownStatics() {
        CastHttpServer server = activeServer;
        activeServer = null;
        activeDevice = null;
        if (server != null) server.stop();
    }

    @Override public void onCreate() {
        super.onCreate();
        instance = this;
        PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
        if (power != null) {
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zhuiju:cast-http-server");
            wakeLock.setReferenceCounted(false);
        }
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
        if (wifi != null) {
            wifiLock = wifi.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "zhuiju:cast-http-server");
            wifiLock.setReferenceCounted(false);
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            shutdown();
            stopSelf();
            return START_NOT_STICKY;
        }
        ensureChannel();
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        acquireLocks();
        return START_NOT_STICKY;
    }

    private void acquireLocks() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire(WAKE_LOCK_MAX_MS);
        } catch (RuntimeException ignored) { }
        try {
            if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
        } catch (RuntimeException ignored) { }
    }

    private void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (RuntimeException ignored) { }
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (RuntimeException ignored) { }
    }

    private void shutdown() {
        releaseLocks();
        shutdownStatics();
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
    }

    private Notification buildNotification() {
        DlnaDevice.Info device = activeDevice;
        String text = device != null
                ? "已投到「" + device.displayName() + "」，锁屏也能继续看"
                : "电视正在播放，锁屏也能继续看";
        Intent stopIntent = new Intent(this, PhoneCastService.class).setAction(ACTION_STOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent stopPending = PendingIntent.getService(this, 0, stopIntent, piFlags);
        Intent openIntent = new Intent(this, PhoneActivity.class);
        PendingIntent openPending = PendingIntent.getActivity(this, 1, openIntent, piFlags);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return builder
                .setSmallIcon(android.R.drawable.ic_menu_share)
                .setContentTitle("阿噗影视投屏中")
                .setContentText(text)
                .setContentIntent(openPending)
                .addAction(new Notification.Action.Builder(null, "停止投屏", stopPending).build())
                .setOngoing(true)
                .build();
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "投屏播放", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("显示正在进行的 DLNA 投屏，点「停止投屏」可结束");
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (manager != null) manager.createNotificationChannel(channel);
        }
    }

    @Override public void onDestroy() {
        shutdown();
        instance = null;
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) {
        return null;
    }
}
