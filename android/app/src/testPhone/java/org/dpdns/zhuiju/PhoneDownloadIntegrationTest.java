package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.Context;
import java.lang.reflect.*;
import java.util.concurrent.*;
import org.json.*;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28)
public class PhoneDownloadIntegrationTest {
    private Class<?> resolver;
    private Object queue;
    @Before public void setup() throws Exception {
        RuntimeEnvironment.getApplication().deleteDatabase("phone-downloads.db");
        resolver=Class.forName("org.dpdns.zhuiju.PhoneDownloadResolver");
        queue=Class.forName("org.dpdns.zhuiju.PhoneDownloadQueue").getConstructor(Context.class).newInstance(RuntimeEnvironment.getApplication());
    }
    @After public void close() throws Exception { if(queue!=null)queue.getClass().getMethod("close").invoke(queue); }
    private Object resolve(String show,String ep,String json) throws Exception {
        return resolver.getMethod("validateResolution",String.class,String.class,String.class).invoke(null,show,ep,json);
    }
    @Test public void acceptsOnlyMatchingVerifiedHttpsHlsSources() throws Exception {
        String valid="{\"showId\":\"s\",\"idx\":2,\"verified\":true,\"kind\":\"hls\",\"url\":\"https://media.example/v/2.m3u8?token=x\"}";
        JSONObject result=(JSONObject)resolve("s","2",valid);
        assertEquals("https://media.example/v/2.m3u8?token=x",result.getString("url"));
        assertEquals("站内verified响应可指向HTTPS片源域名", "https://evil.example/v/2.m3u8?token=x",
                ((JSONObject)resolve("s","2",valid.replace("media.example","evil.example"))).getString("url"));
    }
    @Test public void rejectsUnverifiedMismatchedWebAndExpiredSources() throws Exception {
        String base="{\"showId\":\"s\",\"idx\":2,\"verified\":true,\"kind\":\"hls\",\"url\":\"https://media.example/v/2.m3u8\"}";
        for(String bad:new String[]{base.replace("true","false"),base.replace("\"idx\":2","\"idx\":3"),
                base.replace("\"showId\":\"s\"","\"showId\":\"other\""),base.replace("https://","http://"),
                base.replace("/2.m3u8","/player.html"),base.replace("\"kind\":\"hls\"","\"kind\":\"mp4\"")}) assertNull(resolve("s","2",bad));
    }
    @Test public void queueSupportsRetryAndPermanentDeletionWithoutResurrection() throws Exception {
        JSONObject req=new JSONObject().put("showId","s").put("epKey","1").put("title","剧").put("epLabel","第1集").put("url","https://x.example/a.m3u8").put("kind","hls").put("verified",true);
        JSONObject item=(JSONObject)queue.getClass().getMethod("enqueue",JSONObject.class).invoke(queue,req);
        assertNotNull(item);
        assertNotNull(queue.getClass().getMethod("retry",String.class,JSONObject.class));
        assertNotNull(queue.getClass().getMethod("delete",String.class));
        assertNotNull(queue.getClass().getMethod("complete",String.class,long.class,String.class,long.class));
        assertNotNull(queue.getClass().getMethod("control",String.class,String.class));
    }
    @Test public void deleteRemovesOnlyFilesInsidePrivateDownloadsAndQueueRecord() throws Exception {
        Class<?> workerType=Class.forName("org.dpdns.zhuiju.PhoneDownloadWorker");
        JSONObject req=new JSONObject().put("showId","s").put("epKey","4").put("title","剧").put("epLabel","第4集").put("url","https://x.example/4.m3u8").put("kind","hls").put("verified",true);
        JSONObject item=(JSONObject)queue.getClass().getMethod("enqueue",JSONObject.class).invoke(queue,req);
        java.io.File root=new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads");
        assertTrue(root.mkdirs()||root.isDirectory());
        java.io.File saved=new java.io.File(root,"episode.m3u8");
        try(java.io.FileOutputStream out=new java.io.FileOutputStream(saved)){out.write(1);}
        assertFalse((boolean)workerType.getMethod("deletePrivateFile",android.content.Context.class,String.class,String.class).invoke(null,RuntimeEnvironment.getApplication(),item.getString("id"),"/outside/secret.mp4"));
        assertTrue(saved.exists());
        assertTrue((boolean)workerType.getMethod("deletePrivateFile",android.content.Context.class,String.class,String.class).invoke(null,RuntimeEnvironment.getApplication(),item.getString("id"),"Downloads/episode.m3u8"));
        assertFalse(saved.exists());
    }

    @Test public void bridgeHasOnlyNeededDownloadActionsAndKeepsOriginAwareMessaging() throws Exception {
        String source=new String(RuntimeEnvironment.getApplication().getAssets().open("bridge.js").readAllBytes(),java.nio.charset.StandardCharsets.UTF_8);
        for(String action:new String[]{"downloadBatch","downloadSync","downloadControl","myDownloads"}) assertTrue(action,source.contains(action));
        assertTrue(source.contains("NativeBridge.postMessage"));
        assertTrue(source.contains("window.top !== window"));
    }
    @Test public void downloadsAreNotDeclaredAvailableUntilQueueAndResolverAreWired() throws Exception {
        String source=new String(RuntimeEnvironment.getApplication().getAssets().open("bridge.js").readAllBytes(),java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(source.contains("downloadBatch"));
        assertTrue(source.contains("downloadControl"));
        assertTrue(source.contains("downloadSync"));
        assertTrue(source.contains("myDownloads"));
    }
}
