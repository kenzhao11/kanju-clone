package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import java.net.URL;
import java.util.List;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28)
public class HlsManifestTest {
    private static final class FakeRemux implements HlsDownloadEngine.RemuxFactory {
        final java.util.List<android.media.MediaFormat> formats=new java.util.ArrayList<>();
        final java.util.List<byte[]> data=new java.util.ArrayList<>();
        final java.util.List<Integer> selected=new java.util.ArrayList<>();
        final java.util.List<Integer> writtenTracks=new java.util.ArrayList<>();
        final java.util.List<Long> writtenTimes=new java.util.ArrayList<>();
        final java.io.File target;int activeTrack;int sampleIndex;boolean failWrite;
        FakeRemux(java.io.File target,boolean failWrite){this.target=target;this.failWrite=failWrite;formats.add(format("video/avc",2*1024*1024));formats.add(format("audio/mp4a-latm",32768));data.add(new byte[]{1,2,3});data.add(new byte[]{4,5});}
        private static android.media.MediaFormat format(String mime,int max){android.media.MediaFormat f=new android.media.MediaFormat();f.setString(android.media.MediaFormat.KEY_MIME,mime);f.setInteger(android.media.MediaFormat.KEY_WIDTH,320);f.setInteger(android.media.MediaFormat.KEY_HEIGHT,180);f.setInteger(android.media.MediaFormat.KEY_MAX_INPUT_SIZE,max);return f;}
        public HlsDownloadEngine.RemuxReader reader(java.io.File source){return new HlsDownloadEngine.RemuxReader(){public int trackCount(){return formats.size();}public android.media.MediaFormat trackFormat(int i){return formats.get(i);}public void selectTrack(int i){selected.add(i);}public int sampleTrackIndex(){return sampleIndex<4?sampleIndex%2:-1;}public int readSample(java.nio.ByteBuffer buffer){activeTrack=sampleIndex%2;byte[] bytes=data.get(activeTrack);buffer.put(bytes);return bytes.length;}public long sampleTimeUs(){return sampleIndex<2?1000:500;}public int sampleFlags(){return 1;}public boolean advance(){sampleIndex++;return sampleIndex<4;}public void release(){}};}
        public HlsDownloadEngine.RemuxWriter writer(java.io.File output){return new HlsDownloadEngine.RemuxWriter(){public int addTrack(android.media.MediaFormat format){return formats.indexOf(format)+10;}public void start(){}public void writeSample(int track,java.nio.ByteBuffer buffer,android.media.MediaCodec.BufferInfo info)throws Exception{if(failWrite)throw new java.io.IOException("fake remux write failure");writtenTracks.add(track);writtenTimes.add(info.presentationTimeUs);if(writtenTracks.size()==4)java.nio.file.Files.write(target.toPath(),new byte[]{0,0,0,8,'f','t','y','p'});}public void stop(){}public void release(){}};}
    }
    @Test public void remuxUsesBothTracksNormalizesBackwardAndForwardDiscontinuitiesAndHonorsApi23BufferSizing() throws Exception {
        java.io.File dir=java.nio.file.Files.createTempDirectory("hls-remux-test").toFile(),staging=new java.io.File(dir,"staging.ts"),replacement=new java.io.File(dir,"replacement.mp4"),target=new java.io.File(dir,"episode.mp4");java.nio.file.Files.write(staging.toPath(),new byte[]{1});FakeRemux fake=new FakeRemux(replacement,false);
        HlsDownloadEngine.remuxAndReplace(staging,replacement,target,fake);
        assertEquals(java.util.Arrays.asList(10,11,10,11),fake.writtenTracks);assertEquals(java.util.Arrays.asList(1000L,1000L,41000L,24000L),fake.writtenTimes);assertTrue(target.isFile());
        assertEquals(1040L,HlsDownloadEngine.normalizeSampleTimeUs(500L,1000L,1000L,40L));
        assertEquals(1040L,HlsDownloadEngine.normalizeSampleTimeUs(5_000_000L,1000L,1000L,40L));
        assertEquals(2*1024*1024,HlsDownloadEngine.remuxBufferCapacityForTest(new int[]{32768,2*1024*1024}));assertEquals(1024*1024,HlsDownloadEngine.remuxBufferCapacityForTest(new int[]{0,32768}));
    }
    @Test public void remuxFailureLeavesPreviousCompletedFileUntouched() throws Exception {
        java.io.File dir=java.nio.file.Files.createTempDirectory("hls-remux-failure").toFile(),staging=new java.io.File(dir,"staging.ts"),replacement=new java.io.File(dir,"replacement.mp4"),target=new java.io.File(dir,"episode.mp4");java.nio.file.Files.write(staging.toPath(),new byte[]{1});byte[] old={9,8,7};java.nio.file.Files.write(target.toPath(),old);
        try{HlsDownloadEngine.remuxAndReplace(staging,replacement,target,new FakeRemux(replacement,true));fail("failed remux must not replace prior download");}catch(java.io.IOException expected){assertArrayEquals(old,java.nio.file.Files.readAllBytes(target.toPath()));}
    }
    @Test public void remuxImplementationSelectsAllTracksAndUsesReplacementTemp() throws Exception {
        java.nio.file.Path path=java.nio.file.Paths.get(System.getProperty("user.dir")).toAbsolutePath();
        while(path!=null&&!java.nio.file.Files.isRegularFile(path.resolve("android/app/src/phone/java/org/dpdns/zhuiju/HlsDownloadEngine.java")))path=path.getParent();
        assertNotNull("repository root containing HlsDownloadEngine.java",path);path=path.resolve("android/app/src/phone/java/org/dpdns/zhuiju/HlsDownloadEngine.java");
        String source = new String(java.nio.file.Files.readAllBytes(path), java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(source.contains("sampleTrackIndex()"));
        assertTrue(source.contains("interface RemuxReader"));
        assertTrue(source.contains("interface RemuxWriter"));
        assertTrue(source.contains("KEY_MAX_INPUT_SIZE"));
        assertFalse(source.contains("getSampleSize()"));
        assertTrue(source.contains("replaceCompletedFile(remuxed,target)"));
        assertTrue(source.indexOf("replaceCompletedFile(remuxed,target)") < source.indexOf("deleteTree(tmp)"));
    }
    @Test public void selectsHighestBandwidthThenAreaAndKeepsInheritedQuery() throws Exception {
        String master = "#EXTM3U\n"
                + "#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\n720/index.m3u8\n"
                + "#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=640x360\nlow.m3u8\n"
                + "#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080\nhi.m3u8\n";
        URL selected = HlsDownloadEngine.selectVariant(new URL("https://cdn.example/master.m3u8?token=abc"), master);
        assertEquals("https://cdn.example/hi.m3u8?token=abc", selected.toString());
    }

    @Test public void parsesMapByteRangeAes128AndMediaSequence() throws Exception {
        String media = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n"
                + "#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n"
                + "#EXT-X-MAP:URI=\"init.mp4\",BYTERANGE=\"16@0\"\n"
                + "#EXTINF:4.0,\n#EXT-X-BYTERANGE:100@16\nseg.ts?part=1\n"
                + "#EXTINF:4.0,\n#EXT-X-BYTERANGE:100\nseg.ts?part=1\n#EXT-X-ENDLIST\n";
        List<HlsDownloadEngine.Segment> segments = HlsDownloadEngine.parseMediaPlaylist(
                new URL("https://cdn.example/video/index.m3u8?token=abc"), media);
        assertEquals(2, segments.size());
        assertEquals(7, segments.get(0).sequence);
        assertEquals(4.0, segments.get(0).duration, 0.001);
        assertEquals("https://cdn.example/video/key.bin?token=abc", segments.get(0).keyUrl.toString());
        assertEquals("https://cdn.example/video/init.mp4?token=abc", segments.get(0).mapUrl.toString());
        assertEquals(0, segments.get(0).mapOffset);
        assertEquals(100, segments.get(0).rangeLength);
        assertEquals(16, segments.get(0).rangeOffset);
        assertEquals(116, segments.get(1).rangeOffset);
        assertEquals(100, segments.get(1).rangeLength);
        assertEquals(4.0, segments.get(1).duration, 0.001);
    }

    @Test public void shortHexIvIsLeftPaddedToAes128Width() throws Exception {
        List<HlsDownloadEngine.Segment> segments=HlsDownloadEngine.parseMediaPlaylist(new URL("https://cdn.example/v.m3u8"),"#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\",IV=0x1\n#EXTINF:1,\na.ts\n#EXT-X-ENDLIST\n");
        assertArrayEquals(new byte[15],java.util.Arrays.copyOf(segments.get(0).explicitIv,15));
        assertEquals(1,segments.get(0).explicitIv[15]);
    }

    @Test public void rejectsUnsupportedMapChangesAndDiscontinuitiesInsteadOfCorruptingOfflinePackage() throws Exception {
        String[] unsupported={
                "#EXTM3U\n#EXT-X-MAP:URI=\"init-a.mp4\"\n#EXTINF:1,\na.m4s\n#EXT-X-MAP:URI=\"init-b.mp4\"\n#EXTINF:1,\nb.m4s\n#EXT-X-ENDLIST\n",
                "#EXTM3U\n#EXTINF:1,\na.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:1,\nb.ts\n#EXT-X-ENDLIST\n"
        };
        try { HlsDownloadEngine.parseMediaPlaylist(new URL("https://cdn.example/v.m3u8"), unsupported[0]); fail("invalid init-map transition must remain rejected"); } catch (IllegalArgumentException expected) { assertTrue(expected.getMessage().contains("不支持")); }
        assertEquals(2, HlsDownloadEngine.parseMediaPlaylist(new URL("https://cdn.example/v.m3u8"), "#EXTM3U\n#EXTINF:1,\na.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:1,\nb.ts\n").size());
    }

    @Test public void cancelledHlsFetchDoesNotRetryAfterGenerationBecomesInvalid() throws Exception {
        java.util.concurrent.atomic.AtomicInteger calls=new java.util.concurrent.atomic.AtomicInteger();
        HlsDownloadEngine.setTestFetcher((url,offset,length)->{calls.incrementAndGet();throw new java.io.IOException("connection disconnected");});
        try {
            HlsDownloadEngine.fetchForTest(new URL("https://cdn.example/segment.ts"),()->false);
            fail("cancelled generation must abort before trying network resources");
        } catch (InterruptedException expected) { assertEquals(0,calls.get()); }
        finally { HlsDownloadEngine.setTestFetcher(null); }
    }

    @Test public void hlsRangeUsesProductionHttpValidationAndReadsOnlyValidatedBody() throws Exception {
        java.util.concurrent.atomic.AtomicReference<String> range=new java.util.concurrent.atomic.AtomicReference<>();
        HlsDownloadEngine.setTestConnectionFactory(url->new java.net.HttpURLConnection(url){
            @Override public void disconnect(){} @Override public boolean usingProxy(){return false;} @Override public void connect(){}
            @Override public void setRequestProperty(String key,String value){if("Range".equals(key))range.set(value);}
            @Override public int getResponseCode(){return 206;} @Override public String getHeaderField(String key){return "Content-Range".equals(key)?"bytes 4-7/12":null;}
            @Override public java.io.InputStream getInputStream(){return new java.io.ByteArrayInputStream(new byte[]{4,5,6,7});}
        });
        try{assertArrayEquals(new byte[]{4,5,6,7},HlsDownloadEngine.fetchRangeForTest(new URL("https://cdn.example/blob"),4,4));assertEquals("bytes=4-7",range.get());}
        finally{HlsDownloadEngine.setTestConnectionFactory(null);}
        HlsDownloadEngine.setTestConnectionFactory(url->new java.net.HttpURLConnection(url){@Override public void disconnect(){} @Override public boolean usingProxy(){return false;} @Override public void connect(){} @Override public void setRequestProperty(String key,String value){} @Override public int getResponseCode(){return 200;} @Override public String getHeaderField(String key){return null;} @Override public java.io.InputStream getInputStream(){return new java.io.ByteArrayInputStream(new byte[]{1,2,3,4});}});
        try{HlsDownloadEngine.fetchRangeForTest(new URL("https://cdn.example/blob"),4,4);fail("production path must reject a server that ignores Range");}catch(IllegalArgumentException expected){assertNotNull(expected.getMessage());}finally{HlsDownloadEngine.setTestConnectionFactory(null);}
    }

    @Test public void hlsRangeRequiresExact206ContentRangeAndBodyLength() throws Exception {
        HlsDownloadEngine.validateRangeForTest(206,"bytes 4-7/20",4,4,20);
        try { HlsDownloadEngine.validateRangeForTest(200,null,4,4,20);fail("server ignored Range"); }
        catch(IllegalArgumentException expected) { assertTrue(expected.getMessage().contains("206")); }
        try { HlsDownloadEngine.validateRangeForTest(206,"bytes 3-6/20",4,4,20);fail("wrong range start"); }
        catch(IllegalArgumentException expected) { assertTrue(expected.getMessage().contains("Content-Range")); }
        try { HlsDownloadEngine.validateRangeForTest(206,"bytes 4-7/21",4,4,20);fail("wrong total size"); }
        catch(IllegalArgumentException expected) { assertTrue(expected.getMessage().contains("Content-Range")); }
    }

    @Test public void transientHlsResourceFailureIsRetriedAtMostThreeTimes() throws Exception {
        java.util.concurrent.atomic.AtomicInteger calls=new java.util.concurrent.atomic.AtomicInteger();
        HlsDownloadEngine.setTestFetcher((url,offset,length)->{calls.incrementAndGet();throw new java.io.IOException("fixture failure");});
        try { HlsDownloadEngine.fetchForTest(new URL("https://cdn.example/segment.ts"),()->true);fail("four failed attempts should propagate"); }
        catch(java.io.IOException expected) { assertEquals("one initial attempt plus three retries",4,calls.get()); }
        finally { HlsDownloadEngine.setTestFetcher(null); }
    }

    @Test public void decryptsAes128CbcSegmentWithExplicitIv() throws Exception {
        byte[] key=new byte[16],iv=new byte[16];
        byte[] clear="segment payload".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        javax.crypto.Cipher cipher=javax.crypto.Cipher.getInstance("AES/CBC/PKCS5Padding");
        cipher.init(javax.crypto.Cipher.ENCRYPT_MODE,new javax.crypto.spec.SecretKeySpec(key,"AES"),new javax.crypto.spec.IvParameterSpec(iv));
        byte[] encrypted=cipher.doFinal(clear);
        assertArrayEquals(clear,HlsDownloadEngine.decrypt(encrypted,key,iv));
    }

    @Test public void acceptsCrossOriginHttpsSegmentsKeysAndMaps() throws Exception {
        // 对齐 iOS：跨域 https 公网子资源（分片/密钥/初始化段）允许；非 https 仍由 rejectsUnsupportedEncryptionAndNonHttpsResources 覆盖。
        URL playlist = new URL("https://cdn.example/video/index.m3u8?token=abc");
        List<HlsDownloadEngine.Segment> seg = HlsDownloadEngine.parseMediaPlaylist(playlist,
                "#EXTM3U\n#EXTINF:2,\nhttps://attacker.example/a.ts\n");
        assertEquals("attacker.example", seg.get(0).url.getHost());
        List<HlsDownloadEngine.Segment> key = HlsDownloadEngine.parseMediaPlaylist(playlist,
                "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"https://attacker.example/key.bin\"\n#EXTINF:2,\na.ts\n");
        assertEquals("attacker.example", key.get(0).keyUrl.getHost());
        List<HlsDownloadEngine.Segment> map = HlsDownloadEngine.parseMediaPlaylist(playlist,
                "#EXTM3U\n#EXT-X-MAP:URI=\"https://attacker.example/init.mp4\"\n#EXTINF:2,\na.m4s\n");
        assertEquals("attacker.example", map.get(0).mapUrl.getHost());
        List<HlsDownloadEngine.Segment> sameOrigin = HlsDownloadEngine.parseMediaPlaylist(
                playlist, "#EXTM3U\n#EXTINF:2,\nsegment.ts\n");
        assertEquals("https://cdn.example/video/segment.ts?token=abc", sameOrigin.get(0).url.toString());
    }

    @Test public void rejectsUnsupportedEncryptionAndNonHttpsResources() throws Exception {
        try {
            HlsDownloadEngine.parseMediaPlaylist(new URL("https://cdn.example/v.m3u8"),
                    "#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"key\"\n#EXTINF:2,\na.ts\n");
            fail("unsupported DRM scheme was accepted");
        } catch (IllegalArgumentException expected) { assertTrue(expected.getMessage().contains("SAMPLE-AES")); }
        try {
            HlsDownloadEngine.parseMediaPlaylist(new URL("https://cdn.example/v.m3u8"),
                    "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,KEYFORMAT=\"com.example.drm\",URI=\"key.bin\"\n#EXTINF:2,\na.ts\n");
            fail("non-identity key format must not be accepted as AES-128");
        } catch (IllegalArgumentException expected) { assertTrue(expected.getMessage().contains("KEYFORMAT")); }
        try {
            HlsDownloadEngine.parseMediaPlaylist(new URL("https://cdn.example/v.m3u8"),
                    "#EXTM3U\n#EXT-X-PART:DURATION=0.5,URI=\"part.m4s\"\n#EXTINF:2,\na.ts\n");
            fail("LL-HLS part must be explicitly rejected rather than silently omitted");
        } catch (IllegalArgumentException expected) { assertTrue(expected.getMessage().contains("低延迟")); }
        try {
            HlsDownloadEngine.parseMediaPlaylist(new URL("https://cdn.example/v.m3u8"),
                    "#EXTM3U\n#EXTINF:2,\nhttp://evil.example/a.ts\n");
            fail("insecure child URI was accepted");
        } catch (IllegalArgumentException expected) { assertTrue(expected.getMessage().contains("HTTPS")); }
    }
}
