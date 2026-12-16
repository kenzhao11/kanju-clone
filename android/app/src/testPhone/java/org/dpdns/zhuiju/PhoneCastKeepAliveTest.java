package org.dpdns.zhuiju;

import static org.junit.Assert.*;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.PowerManager;
import android.view.WindowManager;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;

/**
 * REG-047：DLNA 投屏播到中途断。code41 里 CastHttpServer 挂在 PhoneCastActivity 上，
 * 没有前台服务/WakeLock/WifiLock/屏幕常亮，锁屏或页面被回收后服务器停摆，电视断流；
 * 客户端 socket 的 30 秒超时与上游 30 秒读超时也可能在长时间暂停后把连接切掉。
 * 本类只新增，不改既有测试断言。
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = {35})
public class PhoneCastKeepAliveTest {

    private Context app() {
        return RuntimeEnvironment.getApplication();
    }

    private Intent onlineCastIntent() {
        return new Intent(app(), PhoneCastActivity.class)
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

    private DlnaDevice.Info fakeDevice() {
        return new DlnaDevice.Info("客厅电视", "Test", "TV", "MediaRenderer",
                "http://192.168.1.10:1234/desc.xml",
                "http://192.168.1.10:1234/avt", "http://192.168.1.10:1234/rc",
                DlnaSoap.AV_TRANSPORT, DlnaSoap.RENDERING_CONTROL);
    }

    private File tempMedia(int size) throws Exception {
        File file = File.createTempFile("cast-keepalive", ".mp4");
        byte[] data = new byte[size];
        for (int i = 0; i < size; i++) data[i] = (byte) (i * 31 + 7);
        Files.write(file.toPath(), data);
        file.deleteOnExit();
        return file;
    }

    private static void setField(Object target, String name, Object value) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
    }

    @Test public void castPageKeepsScreenOnWhileOpen() {
        ActivityController<PhoneCastActivity> controller =
                Robolectric.buildActivity(PhoneCastActivity.class, onlineCastIntent());
        controller.create();
        try {
            int flags = controller.get().getWindow().getAttributes().flags;
            assertTrue("投屏页必须保持屏幕常亮，锁屏就断流",
                    (flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0);
        } finally {
            controller.destroy();
        }
    }

    @Test public void manifestDeclaresCastForegroundService() throws Exception {
        ServiceInfo info = app().getPackageManager().getServiceInfo(
                new ComponentName(app(), PhoneCastService.class), 0);
        assertNotNull("CastHttpServer 必须由前台服务托管，手机锁屏/后台也不能停", info);
        // 类型在 Manifest 里声明为 mediaPlayback（Android 14+ 启动前台服务需要该权限）；
        // Robolectric 的 ServiceInfo 影子不带 foregroundServiceType 字段，改核权限声明。
        String[] perms = app().getPackageManager()
                .getPackageInfo(app().getPackageName(), PackageManager.GET_PERMISSIONS).requestedPermissions;
        assertTrue("必须声明 FOREGROUND_SERVICE_MEDIA_PLAYBACK",
                perms != null && java.util.Arrays.asList(perms)
                        .contains("android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK"));
    }

    @Test public void foregroundServiceHoldsLocksAndStopReleasesEverything() throws Exception {
        CastHttpServer server = CastHttpServer.forLocalFile(tempMedia(4096));
        server.start();
        org.robolectric.android.controller.ServiceController<PhoneCastService> controller =
                Robolectric.buildService(PhoneCastService.class);
        controller.create();
        try {
            PhoneCastService.start(app(), server, fakeDevice());
            Intent started = null;
            for (Intent intent : Shadows.shadowOf(RuntimeEnvironment.getApplication()).getAllStartedServices()) {
                if (intent.getComponent() != null
                        && PhoneCastService.class.getName().equals(intent.getComponent().getClassName())) {
                    started = intent;
                }
            }
            assertNotNull("连接投屏后必须启动前台服务", started);
            assertEquals(PhoneCastService.ACTION_START, started.getAction());

            controller.get().onStartCommand(started, 0, 1);

            assertTrue("启动服务后服务器继续运行", server.isRunning());
            assertSame(server, PhoneCastService.currentServer());

            PowerManager.WakeLock wakeLock = Shadows.shadowOf(
                    (PowerManager) app().getSystemService(Context.POWER_SERVICE)).getLatestWakeLock();
            assertNotNull("投屏期间必须持有 WakeLock，锁屏也不能让 CPU/服务器睡死", wakeLock);
            assertTrue(wakeLock.isHeld());

            assertTrue("投屏期间 WakeLock 与高性能 WifiLock 必须都持有", PhoneCastService.locksHeldForTest());

            Object notification = Shadows.shadowOf(controller.get()).getLastForegroundNotification();
            assertNotNull("前台服务必须发通知（带停止投屏入口），用户能随时停", notification);
            android.app.Notification n = (android.app.Notification) notification;
            assertTrue("通知必须有停止投屏按钮", n.actions != null && n.actions.length >= 1);

            controller.get().onStartCommand(
                    new Intent(app(), PhoneCastService.class).setAction(PhoneCastService.ACTION_STOP), 0, 2);

            assertFalse("停止投屏后服务器必须停（端口关闭）", server.isRunning());
            assertFalse("停止后必须释放 WakeLock", wakeLock.isHeld());
            assertFalse("停止后 WakeLock 与 WifiLock 必须都释放", PhoneCastService.locksHeldForTest());
            assertNull("停止后不再持有服务器引用", PhoneCastService.currentServer());
        } finally {
            if (server.isRunning()) server.stop();
            controller.destroy();
        }
    }

    @Test public void activityDestroyedBySystemWhileCastingKeepsServerRunning() throws Exception {
        CastHttpServer server = CastHttpServer.forLocalFile(tempMedia(4096));
        server.start();
        ActivityController<PhoneCastActivity> controller =
                Robolectric.buildActivity(PhoneCastActivity.class, onlineCastIntent());
        controller.create();
        try {
            setField(controller.get(), "server", server);
            setField(controller.get(), "connected", true);
            controller.destroy();
            assertTrue("系统回收投屏页（非用户退出）时服务器不能停，前台服务继续托管",
                    server.isRunning());
        } finally {
            if (server.isRunning()) server.stop();
        }
    }

    @Test public void exitCastRequestsForegroundServiceStop() throws Exception {
        ActivityController<PhoneCastActivity> controller =
                Robolectric.buildActivity(PhoneCastActivity.class, onlineCastIntent());
        controller.create();
        try {
            Method exit = PhoneCastActivity.class.getDeclaredMethod("exitCast");
            exit.setAccessible(true);
            exit.invoke(controller.get());
            Intent stopIntent = null;
            for (Intent intent : Shadows.shadowOf(RuntimeEnvironment.getApplication()).getAllStartedServices()) {
                if (intent.getComponent() != null
                        && PhoneCastService.class.getName().equals(intent.getComponent().getClassName())
                        && PhoneCastService.ACTION_STOP.equals(intent.getAction())) {
                    stopIntent = intent;
                }
            }
            assertNotNull("退出投屏必须让前台服务停下来（释放锁、关服务器）", stopIntent);
        } finally {
            controller.destroy();
        }
    }

    @Test public void longPauseDoesNotHitClientOrUpstreamTimeouts() {
        assertEquals("读请求头可有超时，但开始供流后不能用同一把尺切长连接",
                0, CastHttpServer.CLIENT_STREAM_TIMEOUT_MS);
        assertTrue(CastHttpServer.CLIENT_HEADER_TIMEOUT_MS > 0);
        assertEquals("电视暂停很久、手机上游慢时，上游读超时不能还是 30 秒就断流",
                120_000, CastHttpServer.castHttpClient(okhttp3.Dns.SYSTEM).readTimeoutMillis());
    }

    @Test public void serverKeepsServingRangeAfterClientDropsMidStream() throws Exception {
        byte[] data = new byte[200_000];
        for (int i = 0; i < data.length; i++) data[i] = (byte) (i * 17 + 3);
        File file = File.createTempFile("cast-drop", ".mp4");
        Files.write(file.toPath(), data);
        file.deleteOnExit();
        CastHttpServer server = CastHttpServer.forLocalFile(file);
        server.start();
        try {
            // 第一个连接：读一点就直接断开（电视暂停后放弃旧连接的常见形态）。
            try (Socket socket = new Socket("127.0.0.1", server.port())) {
                OutputStream out = socket.getOutputStream();
                out.write(("GET " + pathOf(server.loopbackUrl(file.getName()))
                        + " HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                out.flush();
                byte[] head = new byte[512];
                socket.getInputStream().read(head);
            }
            // 第二个连接：拖进度式 Range 请求必须照常 206 并给出正确字节。
            try (Socket socket = new Socket("127.0.0.1", server.port())) {
                OutputStream out = socket.getOutputStream();
                out.write(("GET " + pathOf(server.loopbackUrl(file.getName()))
                        + " HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=1000-1999\r\n\r\n")
                        .getBytes(StandardCharsets.UTF_8));
                out.flush();
                InputStream in = socket.getInputStream();
                ByteArrayOutputStream all = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) all.write(buf, 0, n);
                String response = all.toString(StandardCharsets.UTF_8.name());
                int split = response.indexOf("\r\n\r\n");
                assertTrue("Range 请求应答 206", response.startsWith("HTTP/1.1 206"));
                byte[] body = Arrays.copyOfRange(all.toByteArray(), split + 4, all.size());
                assertArrayEquals("断开旧连接后 Range 字节必须正确",
                        Arrays.copyOfRange(data, 1000, 2000), body);
            }
        } finally {
            server.stop();
        }
    }

    private static String pathOf(String url) {
        int idx = url.indexOf("/cast/");
        return idx < 0 ? url : url.substring(idx);
    }
}
