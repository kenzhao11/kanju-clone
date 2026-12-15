package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.*;
import org.json.JSONObject;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowLog;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28)
public class PhoneBuild32Test {
    @After public void reset(){PhoneDownloadResolver.setTestConnectionFactory(null);}
    private JSONObject source()throws Exception{return new JSONObject().put("showId","show").put("idx",0).put("verified",true).put("kind","hls").put("url","https://hd.kuktxu.com/video.m3u8?verify=SECRET");}
    private void reason(String code,String show,String ep,String json){
        ShadowLog.clear();assertNull(PhoneDownloadResolver.validateResolution(show,ep,json));
        List<ShadowLog.LogItem> logs=ShadowLog.getLogsForTag("ApuDownload");
        assertTrue("missing validation reason "+code,logs.stream().anyMatch(x->x.msg.contains("phase=resolve-validation")&&x.msg.contains("cause="+code)));
        for(ShadowLog.LogItem x:logs){assertFalse(x.msg.contains("SECRET"));assertFalse(x.msg.contains("verify="));assertFalse(x.msg.contains("Cookie"));assertNull(x.throwable);}
    }
    @Test public void httpsDomainDnsPermitsClashFakeIpRangeBoundaries()throws Exception{
        for(String ip:new String[]{"198.18.0.0","198.18.0.1","198.18.255.255","198.19.0.1","198.19.255.255"})DownloadAddressPolicy.publicAddress(new URL("https://hd.kuktxu.com/a.m3u8?verify=SECRET"),InetAddress.getByName(ip));
    }
    @Test public void fakeIpExceptionNeverAllowsLiteralUrlsOrOtherPrivateDns()throws Exception{
        for(String raw:new String[]{"https://198.18.0.1/a","https://198.19.255.255/a","https://localhost/a","http://hd.kuktxu.com/a","file:///tmp/a","https://[::ffff:198.18.0.1]/a"}){
            try{DownloadAddressPolicy.publicAddress(new URL(raw),InetAddress.getByName("198.18.0.1"));fail("unsafe URL accepted");}catch(IllegalArgumentException expected){assertNotNull(expected.getMessage());}
        }
        for(String ip:new String[]{"10.0.0.1","172.16.0.1","192.168.1.1","127.0.0.1","169.254.1.1","0.0.0.0","100.64.0.1","224.0.0.1","192.0.2.1","198.51.100.1","203.0.113.1","::1","fc00::1","fe80::1"}){
            try{DownloadAddressPolicy.publicAddress(new URL("https://hd.kuktxu.com/a"),InetAddress.getByName(ip));fail("private/reserved DNS accepted: "+ip);}catch(IllegalArgumentException expected){assertNotNull(expected.getMessage());}
        }
    }
    @Test public void validationLogsShowMismatch()throws Exception{reason("show_id_mismatch","other","0",source().toString());}
    @Test public void validationLogsIdxMismatch()throws Exception{reason("idx_mismatch","show","1",source().toString());}
    @Test public void validationAcceptsUnverifiedTentative()throws Exception{JSONObject item=PhoneDownloadResolver.validateResolution("show","0",source().put("verified",false).toString());assertNotNull("verified:false must be accepted aligned with iOS build31",item);assertFalse(item.optBoolean("verified",true));assertEquals("hls",item.getString("kind"));}
    @Test public void validationAcceptsMp4Kind()throws Exception{JSONObject item=PhoneDownloadResolver.validateResolution("show","0",source().put("kind","mp4").put("url","https://hd.kuktxu.com/video.mp4?verify=SECRET").toString());assertNotNull("mp4 official lines must not be rejected as unsupported_kind",item);assertEquals("mp4",item.getString("kind"));}
    @Test public void validationLogsInvalidUrl()throws Exception{reason("invalid_url","show","0",source().put("url","file:///tmp/video.m3u8?verify=SECRET").toString());}
    @Test public void validationLogsOversizedResponse()throws Exception{reason("response_too_large","show","0",new String(new char[65537]).replace('\0','x'));}
    @Test public void validationLogsInvalidInputAndMalformedResponse(){reason("invalid_request","","0","{}");reason("invalid_response","show","0","{");reason("invalid_response","show","0",null);}
    @Test public void zeroBasedIdxRemainsExactAndDoesNotGuessFromEpisodeLabel()throws Exception{
        assertEquals("0",PhoneDownloadResolver.validateResolution("show","0",source().toString()).getString("epKey"));
        assertNull(PhoneDownloadResolver.validateResolution("show","1",source().toString()));
        assertEquals("1",PhoneDownloadResolver.validateResolution("show","1",source().put("idx",1).toString()).getString("epKey"));
    }
    @Test public void streamingOversizeResponseLogsReasonWithoutBody()throws Exception{
        PhoneDownloadResolver.setTestConnectionFactory(url->new HttpURLConnection(url){public void connect(){}public void disconnect(){}public boolean usingProxy(){return false;}public int getResponseCode(){return 200;}public InputStream getInputStream(){return new ByteArrayInputStream(("SECRET"+new String(new char[65537]).replace('\0','x')).getBytes(StandardCharsets.UTF_8));}});
        ShadowLog.clear();try{PhoneDownloadResolver.resolve(RuntimeEnvironment.getApplication(),"show","0","","谷雨","第1集",null);fail("oversize accepted");}catch(IllegalStateException expected){assertEquals("解析响应过大",expected.getMessage());}
        assertTrue(ShadowLog.getLogsForTag("ApuDownload").stream().anyMatch(x->x.msg.contains("cause=response_too_large")));
        for(ShadowLog.LogItem x:ShadowLog.getLogsForTag("ApuDownload"))assertFalse(x.msg.contains("SECRET"));
    }
    @Test public void http500KeepsUnavailableMessageAndStatus()throws Exception{
        PhoneDownloadResolver.setTestConnectionFactory(url->new HttpURLConnection(url){public void connect(){}public void disconnect(){}public boolean usingProxy(){return false;}public int getResponseCode(){return 500;}});
        try{PhoneDownloadResolver.resolve(RuntimeEnvironment.getApplication(),"show","1","","谷雨","第2集",null);fail("500 accepted");}catch(IllegalStateException expected){assertEquals("线路暂时不可用（HTTP 500）",expected.getMessage());}
    }
    @Test public void shippedBootstrapDownloadUiRegressions()throws Exception{
        File report=new File("build/build32-ui-test.log");report.getParentFile().mkdirs();
        Process p=new ProcessBuilder("node","src/testPhone/js/build32-download-ui.cjs").redirectErrorStream(true).redirectOutput(report).start();
        assertTrue("UI fixture timed out",p.waitFor(30,java.util.concurrent.TimeUnit.SECONDS));
        assertEquals(new String(Files.readAllBytes(report.toPath()),StandardCharsets.UTF_8),0,p.exitValue());
    }
}
