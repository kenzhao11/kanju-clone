package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.Context;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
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
    private static byte[] avcFixture() throws Exception {
        java.nio.file.Path cursor=java.nio.file.Paths.get(System.getProperty("user.dir")).toAbsolutePath();
        while(cursor!=null){java.nio.file.Path fixture=cursor.resolve("Tests/fixtures/avc-baseline-320x180-mono.ts");if(java.nio.file.Files.isRegularFile(fixture))return java.nio.file.Files.readAllBytes(fixture);cursor=cursor.getParent();}
        throw new java.io.IOException("valid AVC transport stream fixture missing");
    }
    private static void assertRemuxedMp4(java.io.File file) throws Exception {
        byte[] header=java.nio.file.Files.readAllBytes(file.toPath());assertTrue("fake muxer output carries MP4 ftyp signature",header.length>7&&header[4]=='f'&&header[5]=='t'&&header[6]=='y'&&header[7]=='p');
    }
    private PhoneDownloadQueue queue;
    private PhoneDownloadWorker worker;

    @Before public void setUp() {
        HlsDownloadEngine.setRemuxFactoryForTests(new PhoneTestRemuxFactory());
        Context context = RuntimeEnvironment.getApplication();
        context.deleteDatabase("phone-downloads.db");
        queue = new PhoneDownloadQueue(context);
    }

    @After public void tearDown() throws Exception {
        HlsDownloadEngine.setTestFetcher(null);
        HlsDownloadEngine.setRemuxFactoryForTests(null);
        HlsDownloadEngine.setTestConnectionFactory(null);
        HlsDownloadEngine.setTestConnectionObserver(null);
        PhoneDownloadWorker.setTestConnectionFactory(null);
        if (worker != null) {
            worker.close();
            worker.awaitTermination();
        }
        if (queue != null) queue.close();
    }

    @Test public void directTransferResumesFromExistingPartialOnlyAfterValid206Range() throws Exception {
        byte[] prefix=new byte[]{1,2},suffix=new byte[]{3,4};
        PhoneDownloadWorker.RangeResponse valid=new PhoneDownloadWorker.RangeResponse(206,"bytes 2-3/4",suffix);
        assertArrayEquals(new byte[]{1,2,3,4},PhoneDownloadWorker.appendValidatedRange(prefix,2,4,valid));
        try {
            PhoneDownloadWorker.appendValidatedRange(prefix,2,4,new PhoneDownloadWorker.RangeResponse(200,null,new byte[]{9}));
            fail("server ignoring Range must not append a full response to partial bytes");
        } catch (IllegalStateException expected) { assertTrue(expected.getMessage().contains("206")); }
        try {
            PhoneDownloadWorker.appendValidatedRange(prefix,2,4,new PhoneDownloadWorker.RangeResponse(206,"bytes 1-2/4",suffix));
            fail("mismatched Content-Range must be rejected");
        } catch (IllegalStateException expected) { assertTrue(expected.getMessage().contains("Content-Range")); }
    }

    @Test public void workerNeverResumesPartialWithoutMatchingSourceMetadata() throws Exception {
        JSONObject request=new JSONObject().put("showId","orphan-part").put("epKey","1").put("title","orphan").put("epLabel","第1集").put("url","https://media.example/new.mp4").put("kind","mp4").put("verified",true);JSONObject item=queue.enqueue(request);java.io.File dir=new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads");assertTrue(dir.mkdirs()||dir.isDirectory());try(java.io.FileOutputStream out=new java.io.FileOutputStream(new java.io.File(dir,item.getString("id")+".part"))){out.write(new byte[]{9,9});}
        java.util.concurrent.atomic.AtomicReference<String> range=new java.util.concurrent.atomic.AtomicReference<>();PhoneDownloadWorker.setTestConnectionFactory(url->new HttpURLConnection(url){@Override public void setRequestProperty(String key,String value){if("Range".equals(key))range.set(value);}@Override public void disconnect(){}@Override public boolean usingProxy(){return false;}@Override public void connect(){}@Override public int getResponseCode(){return 200;}@Override public int getContentLength(){return 4;}@Override public InputStream getInputStream(){return new java.io.ByteArrayInputStream(new byte[]{1,2,3,4});}});
        java.util.concurrent.CountDownLatch done=new java.util.concurrent.CountDownLatch(1);worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{if("done".equals(event))done.countDown();});worker.kick();long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);while(done.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();done.await(10,TimeUnit.MILLISECONDS);}assertEquals("orphan .part must restart from byte zero rather than risk cross-source corruption",null,range.get());
    }

    @Test public void workerSendsRangeAndCommitsOnlyValidatedPartialResponse() throws Exception {
        JSONObject request=new JSONObject().put("showId","range-show").put("epKey","1").put("title","Range").put("epLabel","第1集").put("url","https://media.example/episode.mp4").put("kind","mp4").put("verified",true);
        JSONObject item=queue.enqueue(request);java.io.File dir=new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads");assertTrue(dir.mkdirs()||dir.isDirectory());java.io.File partial=new java.io.File(dir,item.getString("id")+".part");try(java.io.FileOutputStream out=new java.io.FileOutputStream(partial)){out.write(new byte[]{1,2});}try(java.io.FileOutputStream meta=new java.io.FileOutputStream(new java.io.File(dir,item.getString("id")+".part.meta"))){meta.write(new JSONObject().put("url","https://media.example/episode.mp4").put("total",4).put("etag","").put("lastModified","Wed, 02 Dec 2026 00:00:00 GMT").toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));}
        queue.getClass().getMethod("claim").invoke(queue);queue.close();queue=new PhoneDownloadQueue(RuntimeEnvironment.getApplication());
        java.util.concurrent.atomic.AtomicReference<String> rangeHeader=new java.util.concurrent.atomic.AtomicReference<>();
        PhoneDownloadWorker.setTestConnectionFactory(url->new HttpURLConnection(url){boolean closed;String requestRange;String ifRange;@Override public void setRequestProperty(String key,String value){if("Range".equals(key))requestRange=value;if("If-Range".equals(key))ifRange=value;}@Override public void disconnect(){closed=true;}@Override public boolean usingProxy(){return false;}@Override public void connect(){}@Override public int getResponseCode(){rangeHeader.set(requestRange);return 206;}@Override public String getHeaderField(String key){if("Content-Range".equals(key))return "bytes 2-3/4";if("Last-Modified".equals(key))return "Wed, 02 Dec 2026 00:00:00 GMT";return null;}@Override public int getContentLength(){return 2;}@Override public InputStream getInputStream(){return new java.io.ByteArrayInputStream(new byte[]{3,4});}});
        java.util.concurrent.CountDownLatch done=new java.util.concurrent.CountDownLatch(1);java.util.concurrent.atomic.AtomicReference<JSONObject> result=new java.util.concurrent.atomic.AtomicReference<>();
        worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{if("done".equals(event)||"failed".equals(event)){result.set(task);done.countDown();}});worker.kick();
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);while(done.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();done.await(10,TimeUnit.MILLISECONDS);}
        assertEquals("bytes=2-",rangeHeader.get());assertNotNull(result.get());assertArrayEquals(new byte[]{1,2,3,4},java.nio.file.Files.readAllBytes(new java.io.File(result.get().getString("path")).toPath()));
    }

    @Test public void pausingDirectTransferDisconnectsActiveNetworkAndKeepsQueuePaused() throws Exception {
        JSONObject request=new JSONObject().put("showId","pause-show").put("epKey","1").put("title","Pause").put("epLabel","第1集").put("url","https://media.example/episode.mp4").put("kind","mp4").put("verified",true);
        JSONObject item=queue.enqueue(request);java.util.concurrent.CountDownLatch reading=new java.util.concurrent.CountDownLatch(1),disconnected=new java.util.concurrent.CountDownLatch(1);
        PhoneDownloadWorker.setTestConnectionFactory(url->new HttpURLConnection(url){volatile boolean closed;@Override public void disconnect(){closed=true;disconnected.countDown();}@Override public boolean usingProxy(){return false;}@Override public void connect(){}@Override public int getResponseCode(){return 200;}@Override public int getContentLength(){return 4;}@Override public InputStream getInputStream(){return new InputStream(){@Override public int read() throws java.io.IOException{reading.countDown();try{disconnected.await(5,TimeUnit.SECONDS);}catch(InterruptedException e){Thread.currentThread().interrupt();throw new java.io.IOException(e);}if(closed)throw new java.io.IOException("connection disconnected");return -1;}};}});
        worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{});worker.kick();assertTrue("transfer did not reach input stream",reading.await(5,TimeUnit.SECONDS));worker.control(item.getString("id"),"pause");assertTrue("pause must disconnect the active connection",disconnected.await(5,TimeUnit.SECONDS));
        assertEquals("paused",queue.snapshot().getJSONObject(0).getString("status"));
        java.io.File partial=new java.io.File(new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads"),item.getString("id")+".part");assertTrue("paused partial data is retained",partial.isFile());
        java.io.File metadata=new java.io.File(partial.getParentFile(),item.getString("id")+".part.meta");assertTrue("resume is bounded to this validated URL/total source metadata",metadata.isFile());
    }

    @Test public void cancellingDirectTransferDisconnectsActiveNetworkAndMarksCancelled() throws Exception {
        JSONObject request=new JSONObject().put("showId","cancel-show").put("epKey","1").put("title","Cancel").put("epLabel","第1集").put("url","https://media.example/episode.mp4").put("kind","mp4").put("verified",true);JSONObject item=queue.enqueue(request);
        java.util.concurrent.CountDownLatch reading=new java.util.concurrent.CountDownLatch(1),disconnected=new java.util.concurrent.CountDownLatch(1);PhoneDownloadWorker.setTestConnectionFactory(url->new HttpURLConnection(url){@Override public void disconnect(){disconnected.countDown();}@Override public boolean usingProxy(){return false;}@Override public void connect(){}@Override public int getResponseCode(){return 200;}@Override public int getContentLength(){return 4;}@Override public InputStream getInputStream(){return new InputStream(){@Override public int read()throws java.io.IOException{reading.countDown();try{disconnected.await(5,TimeUnit.SECONDS);}catch(InterruptedException e){throw new java.io.IOException(e);}throw new java.io.IOException("cancelled");}};}});
        worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{});worker.kick();assertTrue(reading.await(5,TimeUnit.SECONDS));worker.control(item.getString("id"),"cancel");assertTrue(disconnected.await(5,TimeUnit.SECONDS));assertEquals("cancelled",queue.snapshot().getJSONObject(0).getString("status"));
    }

    @Test public void hlsDownloadSynthesizesSingleMp4File() throws Exception {
        byte[] media=avcFixture();
        HlsDownloadEngine.setTestFetcher((url,offset,length)->{String path=url.getPath();if(path.endsWith("master.m3u8"))return "#EXTM3U\n#EXTINF:0.060,\nvideo.ts\n#EXT-X-ENDLIST\n".getBytes(java.nio.charset.StandardCharsets.UTF_8);if(path.endsWith("video.ts"))return media;throw new IllegalArgumentException("unexpected fixture URI "+url);});
        JSONObject req=new JSONObject().put("showId","offline-probe").put("epKey","1").put("title","Offline probe").put("epLabel","第1集").put("url","https://media.example/master.m3u8").put("kind","hls").put("verified",true);queue.enqueue(req);
        java.util.concurrent.CountDownLatch done=new java.util.concurrent.CountDownLatch(1);java.util.concurrent.atomic.AtomicReference<JSONObject> result=new java.util.concurrent.atomic.AtomicReference<>();worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{if("done".equals(event)||"failed".equals(event)){result.set(task);done.countDown();}});worker.kick();
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);while(done.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();done.await(10,TimeUnit.MILLISECONDS);}
        assertNotNull(result.get());assertEquals("done: "+result.get().optString("reason"),"done",result.get().optString("status","done"));java.io.File manifest=new java.io.File(result.get().optString("path"));assertTrue(manifest.isFile());
        // 对齐 iOS finalize：init + 分片按序合成单文件，不再留 index.m3u8 包。
        assertRemuxedMp4(manifest);assertEquals("Offline probe 第1集.mp4",manifest.getName());assertFalse(new java.io.File(manifest.getParentFile(),"hls-"+result.get().getString("id")).exists());assertFalse(new java.io.File(manifest.getParentFile(),".hls-"+result.get().getString("id")+".partial").exists());assertTrue(PhoneDownloadLibrary.isShareableCompletedFile(new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads"),"done",manifest.getAbsolutePath()));
    }
    private static void deleteFixtureTree(java.io.File file){java.io.File[] children=file.listFiles();if(children!=null)for(java.io.File child:children)deleteFixtureTree(child);file.delete();}

    @Test public void directTransferHasOnlyThreeRetriesAfterInitialAttempt() throws Exception {
        JSONObject request=new JSONObject().put("showId","direct-retry").put("epKey","1").put("title","retry").put("epLabel","第1集").put("url","https://media.example/file.mp4").put("kind","mp4").put("verified",true);queue.enqueue(request);
        java.util.concurrent.atomic.AtomicInteger attempts=new java.util.concurrent.atomic.AtomicInteger();PhoneDownloadWorker.setTestConnectionFactory(url->new HttpURLConnection(url){@Override public void disconnect(){}@Override public boolean usingProxy(){return false;}@Override public void connect(){}@Override public int getResponseCode(){attempts.incrementAndGet();return 503;}@Override public int getContentLength(){return -1;}});
        java.util.concurrent.CountDownLatch failed=new java.util.concurrent.CountDownLatch(1);worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{if("failed".equals(event))failed.countDown();});worker.kick();long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);while(failed.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();failed.await(10,TimeUnit.MILLISECONDS);}
        assertTrue("failed event should arrive after retries",failed.getCount()==0);assertEquals("initial attempt plus at most three retries",4,attempts.get());assertEquals("failed",queue.snapshot().getJSONObject(0).getString("status"));
    }

    @Test public void pausingHlsTransferDisconnectsActiveSegmentConnection() throws Exception {
        JSONObject request=new JSONObject().put("showId","pause-hls").put("epKey","1").put("title","Pause HLS").put("epLabel","第1集").put("url","https://media.example/master.m3u8").put("kind","hls").put("verified",true);JSONObject item=queue.enqueue(request);
        java.util.concurrent.CountDownLatch reading=new java.util.concurrent.CountDownLatch(1),disconnected=new java.util.concurrent.CountDownLatch(1);
        HlsDownloadEngine.setTestFetcher((url,offset,length)->{if(url.getPath().endsWith("master.m3u8"))return "#EXTM3U\n#EXTINF:1.0,\nsegment.ts\n#EXT-X-ENDLIST\n".getBytes(java.nio.charset.StandardCharsets.UTF_8);reading.countDown();disconnected.await(5,TimeUnit.SECONDS);throw new java.io.IOException("disconnected");});
        HlsDownloadEngine.setTestConnectionFactory(url->new HttpURLConnection(url){@Override public void disconnect(){disconnected.countDown();}@Override public boolean usingProxy(){return false;}@Override public void connect(){}@Override public int getResponseCode(){return 200;}@Override public int getContentLength(){return 0;}@Override public InputStream getInputStream(){return new java.io.ByteArrayInputStream(new byte[]{1});}});
        worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{});worker.kick();assertTrue(reading.await(5,TimeUnit.SECONDS));worker.control(item.getString("id"),"pause");assertTrue("HLS pause must disconnect the in-flight segment connection",disconnected.await(5,TimeUnit.SECONDS));assertEquals("paused",queue.snapshot().getJSONObject(0).getString("status"));
    }

    @Test public void pauseResumeWaitsForOldHlsResponseAndRejectsItsLateBytes() throws Exception {
        JSONObject request=new JSONObject().put("showId","handoff-hls").put("epKey","1").put("title","handoff").put("epLabel","第1集").put("url","https://media.example/master.m3u8").put("kind","hls").put("verified",true);JSONObject item=queue.enqueue(request);
        CountDownLatch oldFetchStarted=new CountDownLatch(1),releaseOldFetch=new CountDownLatch(1),oldConnectionDisconnected=new CountDownLatch(1),done=new CountDownLatch(1);java.util.concurrent.atomic.AtomicInteger segmentFetches=new java.util.concurrent.atomic.AtomicInteger();java.util.concurrent.atomic.AtomicReference<JSONObject> result=new java.util.concurrent.atomic.AtomicReference<>();byte[] stale=avcFixture(),fresh=avcFixture();
        HlsDownloadEngine.setTestConnectionFactory(url->new HttpURLConnection(url){@Override public void disconnect(){oldConnectionDisconnected.countDown();}@Override public boolean usingProxy(){return false;}@Override public void connect(){}});
        HlsDownloadEngine.setTestFetcher((url,offset,length)->{if(url.getPath().endsWith("master.m3u8"))return "#EXTM3U\n#EXTINF:1.0,\nsegment.ts\n#EXT-X-ENDLIST\n".getBytes(java.nio.charset.StandardCharsets.UTF_8);if(segmentFetches.incrementAndGet()==1){oldFetchStarted.countDown();releaseOldFetch.await(5,TimeUnit.SECONDS);return stale;}return fresh;});
        worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{if("done".equals(event)||"failed".equals(event)){result.set(task);done.countDown();}});worker.kick();assertTrue(oldFetchStarted.await(5,TimeUnit.SECONDS));worker.control(item.getString("id"),"pause");assertTrue("pause disconnect belongs to old generation",oldConnectionDisconnected.await(3,TimeUnit.SECONDS));worker.control(item.getString("id"),"resume");releaseOldFetch.countDown();
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(8);while(done.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();done.await(10,TimeUnit.MILLISECONDS);}
        assertNotNull("new generation should complete after old response is released: "+result.get(),result.get());java.io.File manifest=new java.io.File(result.get().getString("path"));assertRemuxedMp4(manifest);assertEquals("one old response and one serialized fresh fetch",2,segmentFetches.get());
    }

    @Test public void cachedHlsSegmentsAreCountedWhenRecoveringMissingManifest() throws Exception {
        JSONObject request=new JSONObject().put("showId","cached-hls").put("epKey","1").put("title","cached").put("epLabel","第1集").put("url","https://media.example/master.m3u8").put("kind","hls").put("verified",true);JSONObject item=queue.enqueue(request);java.io.File downloads=new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads");java.io.File tmp=new java.io.File(downloads,".hls-"+item.getString("id")+".partial");assertTrue(tmp.mkdirs()||tmp.isDirectory());
        byte[] media=avcFixture();HlsDownloadEngine.setTestFetcher((url,offset,length)->{if(url.getPath().endsWith("master.m3u8"))return "#EXTM3U\n#EXTINF:1.0,\nsegment.ts\n#EXT-X-ENDLIST\n".getBytes(java.nio.charset.StandardCharsets.UTF_8);return media;});
        java.util.concurrent.atomic.AtomicBoolean valid=new java.util.concurrent.atomic.AtomicBoolean(true);try{HlsDownloadEngine.download(RuntimeEnvironment.getApplication(),queue,item,()->valid.get(),(received,total)->valid.set(false),null);fail("cancellation after cached media must leave the manifest uncommitted");}catch(InterruptedException expected){}
        java.io.File cached=new java.io.File(tmp,"segment-000000.ts");assertTrue(cached.isFile());assertFalse(new java.io.File(tmp,"index.m3u8").exists());valid.set(true);
        CountDownLatch done=new CountDownLatch(1);java.util.concurrent.atomic.AtomicReference<JSONObject> result=new java.util.concurrent.atomic.AtomicReference<>();worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{if("done".equals(event)||"failed".equals(event)){result.set(task);done.countDown();}});worker.kick();long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(6);while(done.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();done.await(10,TimeUnit.MILLISECONDS);}
        assertNotNull(result.get());assertEquals(result.get().getLong("size"),queue.snapshot().getJSONObject(0).getLong("total"));assertRemuxedMp4(new java.io.File(result.get().getString("path")));
    }

    @Test public void hlsWorkerDecryptsAes128SegmentsIntoLocallyPlayablePlaylist() throws Exception {
        byte[] key=new byte[16],iv=new byte[16],clear=avcFixture();iv[15]=1;
        javax.crypto.Cipher cipher=javax.crypto.Cipher.getInstance("AES/CBC/PKCS5Padding");cipher.init(javax.crypto.Cipher.ENCRYPT_MODE,new javax.crypto.spec.SecretKeySpec(key,"AES"),new javax.crypto.spec.IvParameterSpec(iv));byte[] encrypted=cipher.doFinal(clear);
        HlsDownloadEngine.setTestFetcher((url,offset,length)->{String path=url.getPath();if(path.endsWith("master.m3u8"))return "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\",IV=0x1\n#EXTINF:4.0,\nsegment.ts\n#EXT-X-ENDLIST\n".getBytes(java.nio.charset.StandardCharsets.UTF_8);if(path.endsWith("key.bin"))return key;if(path.endsWith("segment.ts"))return encrypted;throw new IllegalArgumentException("unexpected fixture URI "+url);});
        JSONObject req=new JSONObject().put("showId","aes-show").put("epKey","1").put("title","AES").put("epLabel","第1集").put("url","https://media.example/master.m3u8").put("kind","hls").put("verified",true);queue.enqueue(req);
        java.util.concurrent.CountDownLatch done=new java.util.concurrent.CountDownLatch(1);java.util.concurrent.atomic.AtomicReference<JSONObject> result=new java.util.concurrent.atomic.AtomicReference<>();worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{if("done".equals(event)||"failed".equals(event)){result.set(task);done.countDown();}});worker.kick();
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);while(done.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();done.await(10,TimeUnit.MILLISECONDS);}
        assertNotNull(result.get());assertEquals("done: "+result.get().optString("reason"),"done",result.get().optString("status","done"));java.io.File manifest=new java.io.File(result.get().optString("path"));assertTrue(manifest.isFile());assertRemuxedMp4(manifest);assertEquals(result.get().getLong("size"),queue.snapshot().getJSONObject(0).getLong("total"));
    }

    @Test public void hlsWorkerStopsAfterThreeTransientRetriesAndRecordsFailure() throws Exception {
        java.util.concurrent.atomic.AtomicInteger calls=new java.util.concurrent.atomic.AtomicInteger();HlsDownloadEngine.setTestFetcher((url,offset,length)->{calls.incrementAndGet();throw new java.io.IOException("fixture failure");});
        JSONObject request=new JSONObject().put("showId","retry-hls").put("epKey","1").put("title","retry").put("epLabel","第1集").put("url","https://media.example/master.m3u8").put("kind","hls").put("verified",true);queue.enqueue(request);
        java.util.concurrent.CountDownLatch failed=new java.util.concurrent.CountDownLatch(1);worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{if("failed".equals(event))failed.countDown();});worker.kick();
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);while(failed.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();failed.await(10,TimeUnit.MILLISECONDS);}
        assertEquals("master resource should be attempted once plus at most three retries",4,calls.get());assertEquals("failed",queue.snapshot().getJSONObject(0).getString("status"));
    }

    @Test public void hlsQueueItemMustBeProcessedInsteadOfRejectedAsNotImplemented() throws Exception {
        HlsDownloadEngine.setTestFetcher((url, offset, length) -> {
            String path=url.getPath();
            if(path.endsWith("master.m3u8")) return ("#EXTM3U\n#EXTINF:4,\nseg.ts\n#EXT-X-ENDLIST\n").getBytes(java.nio.charset.StandardCharsets.UTF_8);
            if(path.endsWith("seg.ts")) return avcFixture();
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
        assertRemuxedMp4(manifest);
    }

    @Test public void directDownloadThrottlesProgressEventsButCompletesExactBytes() throws Exception {
        final int total=2*1024*1024, chunk=8192;
        JSONObject request=new JSONObject().put("showId","throttle-show").put("epKey","1").put("title","Throttle").put("epLabel","第1集").put("url","https://media.example/big.mp4").put("kind","mp4").put("verified",true);queue.enqueue(request);
        PhoneDownloadWorker.setTestConnectionFactory(url->new HttpURLConnection(url){
            @Override public void disconnect(){}
            @Override public boolean usingProxy(){return false;}
            @Override public void connect(){}
            @Override public int getResponseCode(){return 200;}
            @Override public int getContentLength(){return total;}
            @Override public InputStream getInputStream(){
                return new InputStream(){int remaining=total;final byte[] zeros=new byte[chunk];
                    @Override public int read(byte[] b,int off,int len){if(remaining<=0)return -1;int n=Math.min(Math.min(len,chunk),remaining);System.arraycopy(zeros,0,b,off,n);remaining-=n;return n;}
                    @Override public int read(){if(remaining<=0)return -1;remaining--;return 0;}};
            }});
        java.util.concurrent.atomic.AtomicInteger progressEvents=new java.util.concurrent.atomic.AtomicInteger();
        CountDownLatch done=new CountDownLatch(1);java.util.concurrent.atomic.AtomicReference<JSONObject> result=new java.util.concurrent.atomic.AtomicReference<>();
        worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{if("progress".equals(event))progressEvents.incrementAndGet();if("done".equals(event)||"failed".equals(event)){result.set(task);done.countDown();}});worker.kick();
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(20);while(done.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();done.await(10,TimeUnit.MILLISECONDS);}
        assertNotNull("direct download must complete",result.get());
        assertEquals(total,result.get().getLong("size"));
        assertTrue("progress emits must be throttled (2MB in 8KB reads = 256 chunks), got "+progressEvents.get(),progressEvents.get()<=12);
        java.io.File completed=new java.io.File(result.get().getString("path"));assertEquals(total,completed.length());
    }

    @Test public void hlsDownloadThrottlesProgressEventsButCompletes() throws Exception {
        final int segments=60;StringBuilder playlist=new StringBuilder("#EXTM3U\n");for(int i=0;i<segments;i++)playlist.append("#EXTINF:0.1,\nsegment-").append(i).append(".ts\n");playlist.append("#EXT-X-ENDLIST\n");final String listText=playlist.toString();
        byte[] media=avcFixture();HlsDownloadEngine.setTestFetcher((url,offset,length)->{if(url.getPath().endsWith("master.m3u8"))return listText.getBytes(java.nio.charset.StandardCharsets.UTF_8);if(url.getPath().matches(".*/segment-\\d+\\.ts"))return media;throw new IllegalArgumentException("unexpected fixture URI "+url);});
        JSONObject request=new JSONObject().put("showId","hls-throttle").put("epKey","1").put("title","HLS Throttle").put("epLabel","第1集").put("url","https://media.example/master.m3u8").put("kind","hls").put("verified",true);queue.enqueue(request);
        java.util.concurrent.atomic.AtomicInteger progressEvents=new java.util.concurrent.atomic.AtomicInteger();
        CountDownLatch done=new CountDownLatch(1);java.util.concurrent.atomic.AtomicReference<JSONObject> result=new java.util.concurrent.atomic.AtomicReference<>();
        worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{if("progress".equals(event))progressEvents.incrementAndGet();if("done".equals(event)||"failed".equals(event)){result.set(task);done.countDown();}});worker.kick();
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);while(done.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();done.await(10,TimeUnit.MILLISECONDS);}
        assertNotNull("HLS download must complete: "+(result.get()==null?queue.snapshot().optJSONObject(0).optString("reason"):result.get().optString("reason")),result.get());
        assertRemuxedMp4(new java.io.File(result.get().getString("path")));
        assertTrue("HLS progress emits must be throttled across 60 segments, got "+progressEvents.get(),progressEvents.get()<=15);
    }

    private Map<String,ConcurrentHashMap<Long,Set<HttpURLConnection>>> activeHlsOf(PhoneDownloadWorker w) throws Exception {
        java.lang.reflect.Field field=PhoneDownloadWorker.class.getDeclaredField("activeHls");field.setAccessible(true);
        @SuppressWarnings("unchecked") Map<String,ConcurrentHashMap<Long,Set<HttpURLConnection>>> active=(Map<String,ConcurrentHashMap<Long,Set<HttpURLConnection>>>)field.get(w);return active;
    }
    private Set<HttpURLConnection> populateSelfRemovingHlsConnections(PhoneDownloadWorker w,String id,long generation,java.util.concurrent.atomic.AtomicInteger disconnected) throws Exception {
        Set<HttpURLConnection> connections=Collections.synchronizedSet(new HashSet<HttpURLConnection>());
        for(int i=0;i<32;i++){HttpURLConnection c=new HttpURLConnection(new URL("https://media.example/seg"+i+".ts")){@Override public void disconnect(){disconnected.incrementAndGet();connections.remove(this);}@Override public boolean usingProxy(){return false;}@Override public void connect(){}};connections.add(c);}
        ConcurrentHashMap<Long,Set<HttpURLConnection>> byGeneration=new ConcurrentHashMap<>();byGeneration.put(generation,connections);activeHlsOf(w).put(id,byGeneration);return connections;
    }

    @Test public void pausingWhileHlsConnectionsRemoveThemselvesDoesNotThrowConcurrentModification() throws Exception {
        JSONObject request=new JSONObject().put("showId","pause-cme").put("epKey","1").put("title","Pause CME").put("epLabel","第1集").put("url","https://media.example/master.m3u8").put("kind","hls").put("verified",true);JSONObject item=queue.enqueue(request);
        long generation=queue.claim().getJSONObject(0).getLong("generation");
        worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{});
        java.util.concurrent.atomic.AtomicInteger disconnected=new java.util.concurrent.atomic.AtomicInteger();
        populateSelfRemovingHlsConnections(worker,item.getString("id"),generation,disconnected);
        worker.control(item.getString("id"),"pause");
        assertEquals("every active HLS connection must be disconnected exactly once",32,disconnected.get());
        assertEquals("paused",queue.snapshot().getJSONObject(0).getString("status"));
    }

    @Test public void closingWhileHlsConnectionsRemoveThemselvesDoesNotThrowConcurrentModification() throws Exception {
        JSONObject request=new JSONObject().put("showId","close-cme").put("epKey","1").put("title","Close CME").put("epLabel","第1集").put("url","https://media.example/master.m3u8").put("kind","hls").put("verified",true);JSONObject item=queue.enqueue(request);
        long generation=queue.claim().getJSONObject(0).getLong("generation");
        worker=new PhoneDownloadWorker(RuntimeEnvironment.getApplication(),queue,(event,task)->{});
        java.util.concurrent.atomic.AtomicInteger disconnected=new java.util.concurrent.atomic.AtomicInteger();
        populateSelfRemovingHlsConnections(worker,item.getString("id"),generation,disconnected);
        worker.close();
        assertEquals("every active HLS connection must be disconnected exactly once",32,disconnected.get());
    }
}
