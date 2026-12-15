package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import java.net.*;
import java.io.*;
import java.util.List;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowLog;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28)
public class PhoneDownloadFailureTest {
    @After public void close(){PhoneDownloadResolver.setTestConnectionFactory(null);HlsDownloadEngine.setTestConnectionFactory(null);}
    @Test public void resolver502ReportsUnavailableAndLogsStatusWithoutCookiesOrVerify()throws Exception{
        PhoneDownloadResolver.setTestConnectionFactory(url->new HttpURLConnection(url){
            public void disconnect(){}public boolean usingProxy(){return false;}public void connect(){}
            public int getResponseCode(){return 502;}
        });
        try{PhoneDownloadResolver.resolve(RuntimeEnvironment.getApplication(),"show","1","official-v|1080P-官方V","谷雨","第1集",null);fail("502 must fail");}
        catch(IllegalStateException expected){assertTrue(expected.getMessage(),expected.getMessage().contains("线路暂时不可用"));assertFalse(expected.getMessage().contains("未通过站内验证"));}
        List<ShadowLog.LogItem> logs=ShadowLog.getLogsForTag("ApuDownload");assertFalse("HTTP failure must be diagnosable",logs.isEmpty());
        assertTrue(logs.stream().anyMatch(item->item.msg.contains("502")&&item.msg.contains("zhuiju.dpdns.org")));
    }
    @Test public void hlsPlaylist502PersistsUnavailableReasonInQueue()throws Exception{assertHls502QueueReason(false);}
    @Test public void hlsRangeSegment502PersistsUnavailableBeforeInspectingRange()throws Exception{assertHls502QueueReason(true);}
    private void assertHls502QueueReason(boolean segmentFailure)throws Exception{
        android.content.Context context=RuntimeEnvironment.getApplication();context.deleteDatabase("phone-downloads.db");
        HlsDownloadEngine.setTestConnectionFactory(url->new HttpURLConnection(url){
            public void disconnect(){}public boolean usingProxy(){return false;}public void connect(){}
            public int getResponseCode(){return segmentFailure&&url.getPath().endsWith(".m3u8")?200:502;}
            public String getHeaderField(String key){fail("502 must be classified before reading Content-Range");return null;}
            public InputStream getInputStream(){assertTrue(segmentFailure&&url.getPath().endsWith(".m3u8"));return new ByteArrayInputStream(("#EXTM3U\n#EXTINF:1,\n#EXT-X-BYTERANGE:4@68\nhttps://p3.wikjdd.cn/a.png?verify=SECRET\n#EXT-X-ENDLIST\n").getBytes(java.nio.charset.StandardCharsets.UTF_8));}
        });
        try(PhoneDownloadQueue queue=new PhoneDownloadQueue(context)){
            queue.enqueue(new org.json.JSONObject().put("showId","http502").put("epKey","1").put("url","https://lf1.wikjdd.cn/index.m3u8?verify=SECRET").put("verified",true).put("kind","hls"));
            java.util.concurrent.CountDownLatch failed=new java.util.concurrent.CountDownLatch(1);
            PhoneDownloadWorker worker=new PhoneDownloadWorker(context,queue,(event,task)->{if("failed".equals(event))failed.countDown();});
            try{
                worker.kick();long deadline=System.nanoTime()+java.util.concurrent.TimeUnit.SECONDS.toNanos(8);
                while(failed.getCount()>0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();failed.await(10,java.util.concurrent.TimeUnit.MILLISECONDS);}
                assertEquals("worker must emit failure",0,failed.getCount());
                org.json.JSONObject task=queue.snapshot().getJSONObject(0);assertEquals("failed",task.getString("status"));
                assertEquals(segmentFailure?"分片下载失败（线路暂时不可用（HTTP 502）），已重试 3 次":"线路暂时不可用（HTTP 502）",task.getString("reason"));
                for(ShadowLog.LogItem item:ShadowLog.getLogsForTag("ApuDownload")){assertFalse(item.msg.contains("SECRET"));assertFalse(item.msg.contains("verify="));assertNull(item.throwable);}
            }finally{worker.close();worker.awaitTermination();}
        }
    }
    @Test public void crossDomainHttpsChildAllowedHttpRejectedAndLogged()throws Exception{
        // 对齐 iOS：分片/密钥允许跨域 https 公网域名；http 仍拒绝，拒绝日志只带主机不带签名。
        URL resolved=HlsDownloadEngine.resource(new URL("https://lf1.wikjdd.cn/index.m3u8?verify=PLAYLIST_SECRET"),"https://attacker.com/a.png?verify=SEGMENT_SECRET");
        assertEquals("https",resolved.getProtocol());assertEquals("attacker.com",resolved.getHost());
        try{HlsDownloadEngine.resource(new URL("https://lf1.wikjdd.cn/index.m3u8?verify=PLAYLIST_SECRET"),"http://attacker.com/a.png?verify=SEGMENT_SECRET");fail("http child accepted");}catch(IllegalArgumentException expected){}
        List<ShadowLog.LogItem> logs=ShadowLog.getLogsForTag("ApuDownload");assertFalse(logs.isEmpty());assertTrue(logs.stream().anyMatch(item->item.msg.contains("attacker.com")));
        for(ShadowLog.LogItem item:logs){assertFalse(item.msg.contains("SECRET"));assertFalse(item.msg.contains("verify="));assertFalse(item.msg.contains("Cookie"));assertNull("never log throwable with signed URLs",item.throwable);}
    }
    @Test public void hlsHttpFailureLogsStatusAndHostOnly()throws Exception{
        HlsDownloadEngine.setTestConnectionFactory(url->new HttpURLConnection(url){public void disconnect(){}public boolean usingProxy(){return false;}public void connect(){}public int getResponseCode(){return 403;}});
        try{HlsDownloadEngine.fetchForTest(new URL("https://p3.wikjdd.cn/a.png?verify=SECRET"),()->true);fail("403 accepted");}catch(Exception expected){}
        List<ShadowLog.LogItem> logs=ShadowLog.getLogsForTag("ApuDownload");assertTrue(logs.stream().anyMatch(item->item.msg.contains("403")&&item.msg.contains("p3.wikjdd.cn")));
        for(ShadowLog.LogItem item:logs){assertFalse(item.msg.contains("SECRET"));assertNull(item.throwable);}
    }
}
