package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.Context;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class PhoneDownloadWorkerTest {
    private PhoneDownloadQueue queue;
    private PhoneDownloadWorker worker;

    @Before public void setUp() {
        Context context = RuntimeEnvironment.getApplication();
        context.deleteDatabase("phone-downloads.db");
        queue = new PhoneDownloadQueue(context);
    }

    @After public void tearDown() throws Exception {
        HlsDownloadEngine.setTestFetcher(null);
        if (worker != null) {
            worker.close();
            worker.awaitTermination();
        }
        if (queue != null) queue.close();
    }

    @Test public void hlsQueueItemMustBeProcessedInsteadOfRejectedAsNotImplemented() throws Exception {
        HlsDownloadEngine.setTestFetcher((url, offset, length) -> {
            String path=url.getPath();
            if(path.endsWith("master.m3u8")) return ("#EXTM3U\n#EXTINF:4,\nseg.ts\n#EXT-X-ENDLIST\n").getBytes(java.nio.charset.StandardCharsets.UTF_8);
            if(path.endsWith("seg.ts")) return new byte[]{1,2,3,4};
            throw new IllegalArgumentException("unexpected fixture URI "+url);
        });
        JSONObject request = new JSONObject()
                .put("showId", "hls-test")
                .put("epKey", "1")
                .put("title", "HLS fixture")
                .put("epLabel", "第1集")
                .put("url", "https://media.example/master.m3u8")
                .put("kind", "hls")
                .put("verified", true);
        assertNotNull(queue.enqueue(request));

        CountDownLatch terminal = new CountDownLatch(1);
        AtomicReference<String> event = new AtomicReference<>();
        AtomicReference<String> reason = new AtomicReference<>("");
        AtomicReference<String> eventPath = new AtomicReference<>("");
        worker = new PhoneDownloadWorker(RuntimeEnvironment.getApplication(), queue, (name, task) -> {
            if ("done".equals(name) || "failed".equals(name)) {
                event.set(name);
                reason.set(task.optString("reason"));
                if ("failed".equals(name)) reason.set("failed:" + task.optString("reason"));
                eventPath.set(task.optString("path"));
                terminal.countDown();
            }
        });
        worker.kick();

        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (terminal.getCount() != 0 && System.nanoTime() < deadline) {
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
            terminal.await(10, TimeUnit.MILLISECONDS);
        }
        assertEquals("HLS must be processed, not rejected as unimplemented; reason="+reason.get(), "done", event.get());
        assertFalse(reason.get().contains("将在阶段 C 接入"));
        java.io.File manifest=new java.io.File(eventPath.get());
        assertTrue(manifest.isFile());
        String localized=new String(java.nio.file.Files.readAllBytes(manifest.toPath()),java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(localized.contains("segment-000000.bin"));
        assertArrayEquals(new byte[]{1,2,3,4},java.nio.file.Files.readAllBytes(new java.io.File(manifest.getParentFile(),"segment-000000.bin").toPath()));
    }
}
