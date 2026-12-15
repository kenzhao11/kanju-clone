package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.Context;
import java.lang.reflect.*;
import org.json.*;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class PhoneDownloadQueueTest {
    private Object queue;
    private Class<?> type;
    @Before public void open() throws Exception {
        RuntimeEnvironment.getApplication().deleteDatabase("phone-downloads.db");
        type = Class.forName("org.dpdns.zhuiju.PhoneDownloadQueue");
        queue = type.getConstructor(Context.class).newInstance(RuntimeEnvironment.getApplication());
    }
    @After public void close() throws Exception { if (queue != null) call("close", new Class<?>[0]); }
    private Object call(String name, Class<?>[] types, Object... args) throws Exception {
        try { return type.getMethod(name, types).invoke(queue, args); }
        catch (InvocationTargetException e) { throw new AssertionError(e.getCause()); }
    }
    private JSONObject request(String show, String ep) throws Exception {
        return new JSONObject().put("showId", show).put("epKey", ep).put("title", "中文 / 剧名")
                .put("epLabel", "第" + ep + "集").put("url", "https://cdn.example/episode.mp4?token=ok")
                .put("kind", "mp4").put("verified", true);
    }
    private JSONObject add(String show, String ep) throws Exception {
        return (JSONObject) call("enqueue", new Class<?>[]{JSONObject.class}, request(show, ep));
    }
    private JSONArray snapshot() throws Exception { return (JSONArray) call("snapshot", new Class<?>[0]); }
    private JSONObject control(String id, String action) throws Exception {
        return (JSONObject) call("control", new Class<?>[]{String.class,String.class}, id, action);
    }
    @Test public void episodeIdentityIsIdempotentAndSurvivesReopen() throws Exception {
        JSONObject first = add("show-1","0");
        assertEquals(first.getString("id"), add("show-1","0").getString("id"));
        add("show-1","1");
        call("close", new Class<?>[0]);
        queue = type.getConstructor(Context.class).newInstance(RuntimeEnvironment.getApplication());
        assertEquals(2, snapshot().length());
        assertEquals("queued", snapshot().getJSONObject(0).getString("status"));
        assertTrue(first.getString("name").contains("中文"));
        assertFalse(first.getString("name").contains("/"));
    }
    @Test public void activityHandleDoesNotResetServiceOwnedRunningTaskButServiceStartupRecoversIt() throws Exception {
        JSONObject first=add("service-owner","1");
        call("claim",new Class<?>[0]);
        call("close",new Class<?>[0]);queue=type.getConstructor(Context.class,boolean.class).newInstance(RuntimeEnvironment.getApplication(),false);
        assertEquals("running",snapshot().getJSONObject(0).getString("status"));
        call("close",new Class<?>[0]);queue=type.getConstructor(Context.class,boolean.class).newInstance(RuntimeEnvironment.getApplication(),true);
        assertEquals("queued",snapshot().getJSONObject(0).getString("status"));
        assertEquals(first.getString("id"),snapshot().getJSONObject(0).getString("id"));
    }

    @Test public void claimsAtMostTwoAndPersistsInterruptionHonestly() throws Exception {
        add("s","0"); add("s","1"); add("s","2");
        JSONArray claimed = (JSONArray) call("claim", new Class<?>[0]);
        assertEquals(2, claimed.length());
        assertEquals(0, ((JSONArray)call("claim", new Class<?>[0])).length());
        call("close", new Class<?>[0]);
        queue = type.getConstructor(Context.class).newInstance(RuntimeEnvironment.getApplication());
        int queued=0;
        for (int i=0;i<snapshot().length();i++) if (snapshot().getJSONObject(i).getString("status").equals("queued")) queued++;
        assertEquals("interrupted in-flight work plus the unclaimed episode remain queued",3,queued);
    }
    @Test public void pauseResumeCancelRejectLateProgressAndDeletionNeverRevives() throws Exception {
        JSONObject task=add("s","0"); String id=task.getString("id");
        JSONObject running=((JSONArray)call("claim",new Class<?>[0])).getJSONObject(0);
        long generation=running.getLong("generation");
        assertEquals("paused",control(id,"pause").getString("status"));
        assertFalse((boolean)call("progress",new Class<?>[]{String.class,long.class,long.class,long.class},id,generation,20L,100L));
        assertEquals("queued",control(id,"resume").getString("status"));
        assertEquals("cancelled",control(id,"cancel").getString("status"));
        assertEquals("cancelled",control(id,"resume").getString("status"));
        call("deleteUnfinished",new Class<?>[]{String.class},id);
        assertEquals(0,snapshot().length());
        assertFalse((boolean)call("progress",new Class<?>[]{String.class,long.class,long.class,long.class},id,generation,100L,100L));
        assertNotEquals(id,add("s","0").getString("id"));
    }
    @Test public void failureRetryRequiresFreshValidatedSource() throws Exception {
        String id=add("s","0").getString("id");
        JSONObject running=((JSONArray)call("claim",new Class<?>[0])).getJSONObject(0);
        call("fail",new Class<?>[]{String.class,long.class,String.class},id,running.getLong("generation"),"HTTP 403");
        assertEquals("failed",control(id,"resume").getString("status"));
        JSONObject fresh=request("s","0").put("url","https://cdn.example/new.mp4");
        JSONObject retried=(JSONObject)call("retry",new Class<?>[]{String.class,JSONObject.class},id,fresh);
        assertEquals("queued",retried.getString("status"));
        assertEquals("https://cdn.example/new.mp4",retried.getString("url"));
    }
    @Test public void invalidRequestsNeverPersist() throws Exception {
        // verified:false 自 0.1.22 起按 iOS build31 放行入队（见 PhoneAlign0122Test），不再算非法请求。
        for (JSONObject bad:new JSONObject[]{request("","0"),
                request("s","-1"), request("s","0").put("url","file:///data/local/test.mp4"),
                request("s","0").put("url","https://user:pw@cdn.example/x.mp4"),
                request("s","0").put("url","https://cdn.example/player.html"),
                request("s","0").put("kind","page")}) {
            assertNull(call("enqueue",new Class<?>[]{JSONObject.class},bad));
        }
        assertEquals(0,snapshot().length());
    }
    @Test public void unknownLengthDoesNotInventPercentAndSnapshotsAreDetached() throws Exception {
        String id=add("s","0").getString("id");
        JSONObject running=((JSONArray)call("claim",new Class<?>[0])).getJSONObject(0);
        assertTrue((boolean)call("progress",new Class<?>[]{String.class,long.class,long.class,long.class},id,running.getLong("generation"),1024L,0L));
        JSONObject task=snapshot().getJSONObject(0);
        assertEquals(0,task.getLong("total")); assertEquals(1024,task.getLong("received"));
        task.put("status","done");
        assertEquals("running",snapshot().getJSONObject(0).getString("status"));
    }
}
