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
        if (worker != null) {
            worker.close();
            worker.awaitTermination();
        }
        if (queue != null) queue.close();
    }

    @Test public void hlsQueueItemMustBeProcessedInsteadOfRejectedAsNotImplemented() throws Exception {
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
        worker = new PhoneDownloadWorker(RuntimeEnvironment.getApplication(), queue, (name, task) -> {
            if ("done".equals(name) || "failed".equals(name)) {
                event.set(name);
                reason.set(task.optString("reason"));
                terminal.countDown();
            }
        });
        worker.kick();

        assertTrue("worker did not report a terminal HLS result", terminal.await(5, TimeUnit.SECONDS));
        assertEquals("HLS must be downloaded and packaged, not rejected as unimplemented", "done", event.get());
        assertFalse(reason.get(), reason.get().contains("将在阶段 C 接入"));
    }
}
