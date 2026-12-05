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
    @Test public void rejectedHostIsLoggedWithoutVerifyCookieOrUrl()throws Exception{
        try{HlsDownloadEngine.resource(new URL("https://lf1.wikjdd.cn/index.m3u8?verify=PLAYLIST_SECRET"),"https://attacker.com/a.png?verify=SEGMENT_SECRET");fail("unrelated domain accepted");}catch(IllegalArgumentException expected){}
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
