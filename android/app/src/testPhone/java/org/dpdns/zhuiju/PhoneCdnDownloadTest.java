package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.Context;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONObject;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28)
public class PhoneCdnDownloadTest {
    private Context context;
    private PhoneDownloadQueue queue;
    private static final String BASE="https://lf1.wikjdd.cn/runtime/fixture/index.m3u8?verify=PLAYLIST_SECRET";
    @Before public void setup(){HlsDownloadEngine.setRemuxFactoryForTests(new PhoneTestRemuxFactory());context=RuntimeEnvironment.getApplication();context.deleteDatabase("phone-downloads.db");queue=new PhoneDownloadQueue(context);}
    @After public void close(){HlsDownloadEngine.setRemuxFactoryForTests(null);HlsDownloadEngine.setTestConnectionFactory(null);HlsDownloadEngine.setTestFetcher(null);queue.close();}
    private String manifest(int count){StringBuilder m=new StringBuilder("#EXTM3U\n#EXT-X-TARGETDURATION:1\n");for(int i=0;i<count;i++)m.append("#EXTINF:0.060,\n#EXT-X-BYTERANGE:4@68\nhttps://p3.wikjdd.cn/kj-resources/fixture/segment_").append(i).append(".png?verify=SEGMENT_SECRET\n");return m.append("#EXT-X-ENDLIST\n").toString();}
    private JSONObject task(String show)throws Exception{return queue.enqueue(new JSONObject().put("showId",show).put("epKey","1").put("url",BASE).put("verified",true).put("kind","hls"));}
    private byte[] avcFixture()throws Exception{java.nio.file.Path cursor=java.nio.file.Paths.get(System.getProperty("user.dir")).toAbsolutePath();while(cursor!=null){java.nio.file.Path p=cursor.resolve("Tests/fixtures/avc-baseline-320x180-mono.ts");if(Files.isRegularFile(p))return Files.readAllBytes(p);cursor=cursor.getParent();}throw new IOException("valid AVC transport stream fixture missing");}
    private void assertPlayableMp4(File file)throws Exception{byte[] b=Files.readAllBytes(file.toPath());assertTrue("fake muxer output carries MP4 ftyp signature",b.length>7&&b[4]=='f'&&b[5]=='t'&&b[6]=='y'&&b[7]=='p');}
    @Test public void parses544PngRangesAcrossSiblingCdnHostsWithOwnVerify()throws Exception{
        List<HlsDownloadEngine.Segment> segments=HlsDownloadEngine.parseMediaPlaylist(new URL(BASE),manifest(544));
        assertEquals(544,segments.size());
        for(HlsDownloadEngine.Segment s:segments){assertEquals("p3.wikjdd.cn",s.url.getHost());assertEquals("verify=SEGMENT_SECRET",s.url.getQuery());assertEquals(68,s.rangeOffset);assertEquals(4,s.rangeLength);assertTrue(s.url.getPath().endsWith(".png"));}
    }
    @Test public void permitsSameRegistrableDomainForSegmentsKeysMapsAndMasterWithoutLeakingQuery()throws Exception{
        URL base=new URL("https://a.example.co.uk/master.m3u8?verify=PLAYLIST_SECRET");
        assertEquals("https://b.example.co.uk/media.m3u8",HlsDownloadEngine.selectVariant(base,"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://b.example.co.uk/media.m3u8\n").toString());
        List<HlsDownloadEngine.Segment> s=HlsDownloadEngine.parseMediaPlaylist(base,"#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"https://key.example.co.uk/key\"\n#EXT-X-MAP:URI=\"https://init.example.co.uk/init.mp4\"\n#EXTINF:1,\nhttps://b.example.co.uk/a.m4s\n");
        assertNull(s.get(0).url.getQuery());assertNull(s.get(0).keyUrl.getQuery());assertNull(s.get(0).mapUrl.getQuery());
    }
    @Test public void rejectsPrivateSuffixTricksAndAllowsCrossDomainPublic()throws Exception{
        // 对齐 iOS 后跨域 https 公网子资源允许（不同可注册域名、私有后缀租户都不再拦）；
        // 本机/内网字面量、userinfo、fragment、http/file 仍必须拒绝，公网 HTTPS 非默认端口允许。
        for(String raw:new String[]{"https://localhost/a","https://127.0.0.1/a","https://2130706433/a","https://0x7f000001/a","https://[::1]/a","https://10.0.0.1/a","https://host.local/a","https://host.internal/a","http://p3.wikjdd.cn/a","file:///tmp/a","https://u:p@p3.wikjdd.cn/a","https://p3.wikjdd.cn/a#secret"}){
            try{HlsDownloadEngine.resource(new URL(BASE),raw);fail("unsafe child accepted: "+raw);}catch(IllegalArgumentException expected){assertNotNull(expected.getMessage());}
        }
        DownloadAddressPolicy.host(new URL("https://p3.wikjdd.cn:8443/a"));
        assertEquals("https://p3.wikjdd.cn.evil.com/a",HlsDownloadEngine.resource(new URL(BASE),"https://p3.wikjdd.cn.evil.com/a").toString());
        assertEquals("https://evilwikjdd.cn/a",HlsDownloadEngine.resource(new URL(BASE),"https://evilwikjdd.cn/a").toString());
        assertEquals("https://two.github.io/a",HlsDownloadEngine.resource(new URL("https://one.github.io/a"),"https://two.github.io/a").toString());
    }
    @Test public void dnsRejectsPrivateAndMixedAddressesButAcceptsPublic()throws Exception{
        URL url=new URL(BASE);
        for(String ip:new String[]{"127.0.0.1","10.1.2.3","172.16.1.1","192.168.1.1","169.254.169.254","100.64.0.1","0.0.0.0","224.0.0.1","::1","fc00::1","fe80::1"}){
            try{DownloadAddressPolicy.publicAddress(url,InetAddress.getByName(ip));fail("private DNS result accepted: "+ip);}catch(IllegalArgumentException expected){assertNotNull(expected.getMessage());}
        }
        DownloadAddressPolicy.publicAddress(url,InetAddress.getByName("8.8.8.8"));
    }
    @Test public void publicDnsCidrBoundariesDoNotRejectAdjacentCdnAddresses()throws Exception{
        URL url=new URL(BASE);
        for(String ip:new String[]{"192.0.0.9","192.0.0.10","192.0.1.1","192.0.3.1","192.2.1.1","198.51.99.255","198.51.101.0","203.0.112.255","203.0.114.0","198.17.255.255","198.20.0.0"})
            DownloadAddressPolicy.publicAddress(url,InetAddress.getByName(ip));
    }
    @Test public void reservedDnsCidrsRejectTheirFirstAndLastAddresses()throws Exception{
        URL url=new URL(BASE);
        for(String ip:new String[]{"192.0.0.0","192.0.0.255","192.0.2.0","192.0.2.255","198.51.100.0","198.51.100.255","203.0.113.0","203.0.113.255"}){
            try{DownloadAddressPolicy.publicAddress(url,InetAddress.getByName(ip));fail("reserved DNS result accepted: "+ip);}catch(IllegalArgumentException expected){assertNotNull(expected.getMessage());}
        }
    }
    @Test public void rejectsImpossibleAndOverflowingContentRanges()throws Exception{
        for(String range:new String[]{"bytes 68-71/70","bytes 68-71/0","bytes 9223372036854775806-9223372036854775807/9223372036854775807"}){
            try{HlsDownloadEngine.validateRangeForTest(206,range,range.contains("922337")?Long.MAX_VALUE-1:68,4,range.contains("922337")?Long.MAX_VALUE:range.endsWith("/0")?0:70);fail("impossible Content-Range accepted");}catch(IllegalArgumentException expected){assertNotNull(expected.getMessage());}
        }
    }
    @Test public void pngRangeRejectsIgnoredOffsetWrongRangeShortAndOversizedBodies()throws Exception{
        for(int mode=0;mode<4;mode++){
            final int scenario=mode;
            HlsDownloadEngine.setTestConnectionFactory(url->new HttpURLConnection(url){
                public void disconnect(){} public boolean usingProxy(){return false;} public void connect(){}
                public int getResponseCode(){return scenario==0?200:206;}
                public String getHeaderField(String key){return "Content-Range".equals(key)?(scenario==1?"bytes 0-3/80":"bytes 68-71/80"):null;}
                public InputStream getInputStream(){return new ByteArrayInputStream(new byte[scenario==2?3:80]);}
            });
            try{HlsDownloadEngine.fetchRangeForTest(new URL("https://p3.wikjdd.cn/a.png?verify=SECRET"),68,4);fail("corrupt range accepted, mode="+mode);}catch(Exception expected){assertNotNull(expected.getMessage());}
        }
    }
    private HttpURLConnection connection(URL url,String playlist,byte[] media,AtomicInteger first,AtomicInteger second,boolean failSecond,List<String> ranges){return new HttpURLConnection(url){
        String range;
        public void disconnect(){} public boolean usingProxy(){return false;} public void connect(){}
        public void setRequestProperty(String k,String v){if("Range".equals(k)){range=v;ranges.add(v);}}
        public int getResponseCode(){if(url.getPath().endsWith(".m3u8"))return 200;if(url.getPath().contains("segment_0"))first.incrementAndGet();else second.incrementAndGet();return failSecond&&url.getPath().contains("segment_1")?503:206;}
        public String getHeaderField(String k){return "Content-Range".equals(k)?"bytes 68-"+(67+media.length)+"/"+(68+media.length):null;}
        public InputStream getInputStream(){if(url.getPath().endsWith(".m3u8"))return new ByteArrayInputStream(playlist.getBytes(StandardCharsets.UTF_8));assertEquals("bytes=68-"+(67+media.length),range);return new ByteArrayInputStream(media);}
    };}
    @Test public void packagesPngByteRangeVideoForSilentDecodeThroughRealHttpPath()throws Exception{
        byte[] video=avcFixture();
        String playlist="#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:0.060,\n#EXT-X-BYTERANGE:"+video.length+"@68\nhttps://p3.wikjdd.cn/kj-resources/fixture/segment_000000.png?verify=SEGMENT_SECRET\n#EXT-X-ENDLIST\n";
        HlsDownloadEngine.setTestConnectionFactory(url->new HttpURLConnection(url){
            String range;
            public void disconnect(){}public boolean usingProxy(){return false;}public void connect(){}
            public void setRequestProperty(String key,String value){if("Range".equals(key))range=value;}
            public int getResponseCode(){return url.getPath().endsWith(".m3u8")?200:206;}
            public String getHeaderField(String key){return "Content-Range".equals(key)?"bytes 68-"+(67+video.length)+"/"+(68+video.length):null;}
            public InputStream getInputStream(){if(url.getPath().endsWith(".m3u8"))return new ByteArrayInputStream(playlist.getBytes(StandardCharsets.UTF_8));assertEquals("bytes=68-"+(67+video.length),range);return new ByteArrayInputStream(video);}
        });
        File local=HlsDownloadEngine.download(context,queue,task("cdn-decode"),()->true,(a,b)->{},null);
        // 验证真实 HTTP Range 路径返回的 HLS 分片被转封装为 MP4。
        assertTrue(local.isFile());assertPlayableMp4(local);
    }
    @Test public void pngByteRangesUseProductionHttpAndResumeCompletedSegmentsWithoutPngHeaders()throws Exception{
        JSONObject task=task("cdn-resume");byte[] media=avcFixture();String playlist=manifest(2).replace("BYTERANGE:4@68","BYTERANGE:"+media.length+"@68");AtomicInteger first=new AtomicInteger(),second=new AtomicInteger();List<String> ranges=Collections.synchronizedList(new ArrayList<>());
        HlsDownloadEngine.setTestConnectionFactory(url->connection(url,playlist,media,first,second,true,ranges));
        try{HlsDownloadEngine.download(context,queue,task,()->true,(a,b)->{},null);fail("second segment failure must prevent completion");}catch(Exception expected){assertTrue(first.get()>0);}
        File temp=new File(context.getFilesDir(),"Downloads/.hls-"+task.getString("id")+".partial");
        assertArrayEquals(media,Files.readAllBytes(new File(temp,"segment-000000.ts").toPath()));
        int firstBefore=first.get();HlsDownloadEngine.setTestConnectionFactory(url->connection(url,playlist,media,first,second,false,ranges));
        File local=HlsDownloadEngine.download(context,queue,task,()->true,(a,b)->{},null);
        assertEquals("completed segment is resumed from validated cache",firstBefore,first.get());
        // 单文件合成：两片按序拼接，不再生成本地清单（清单文本断言随必改5 一并移除）。
        assertPlayableMp4(local);
    }
}
