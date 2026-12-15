package org.dpdns.zhuiju;

import static org.junit.Assert.*;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Instrumented twin of the Robolectric offline tests: runs against the real
 * app-private filesDir on a device/emulator, whose ancestors above Downloads
 * (e.g. /data/user/0) are symlinks — the layout that made every downloaded
 * row unplayable on the S20 while JVM temp dirs passed.
 */
@RunWith(AndroidJUnit4.class)
public class PhoneOfflineRealFilesTest {
    private Context context;
    private PhoneDownloadQueue queue;

    static class FakeEngine implements PhoneOfflinePlayerActivity.Engine {
        String id; boolean playing, released; long loadedPosition;
        public void load(JSONObject item, long p){ id=item.optString("id"); loadedPosition=p; }
        public void play(){ playing=true; }
        public void pause(){ playing=false; }
        public void seek(long p){}
        public void speed(float s){}
        public long position(){ return loadedPosition; }
        public long duration(){ return 120000; }
        public boolean playing(){ return playing; }
        public void release(){ released=true; }
    }

    @Before public void setup(){
        context=InstrumentationRegistry.getInstrumentation().getTargetContext();
        context.deleteDatabase("phone-downloads.db");
        queue=new PhoneDownloadQueue(context,false);
    }
    @After public void close(){
        PhoneOfflinePlayerActivity.setEngineFactoryForTests(null);
        if(queue!=null)queue.close();
    }

    private File downloadsRoot(){ File root=new File(context.getFilesDir(),"Downloads"); assertTrue(root.mkdirs()||root.isDirectory()); return root; }

    private JSONObject enqueueDone(String show,String ep,String kind) throws Exception {
        JSONObject item=queue.enqueue(new JSONObject().put("showId",show).put("epKey",ep).put("title","真机离线测试剧").put("epLabel","第"+ep+"集").put("url","https://media.example/a").put("kind",kind).put("verified",true));
        JSONArray claimed=queue.claim(); long gen=0;
        for(int i=0;i<claimed.length();i++) if(item.getString("id").equals(claimed.getJSONObject(i).getString("id"))) gen=claimed.getJSONObject(i).getLong("generation");
        return new JSONObject(item.toString()).put("generation",gen);
    }
    private JSONObject doneMp4(String show,String ep) throws Exception {
        JSONObject item=enqueueDone(show,ep,"mp4");
        File f=new File(downloadsRoot(),item.getString("id")+".mp4");
        Files.write(f.toPath(),new byte[]{0,0,0,24,'f','t','y','p','i','s','o','m',1,2,3,4});
        assertTrue(queue.complete(item.getString("id"),item.getLong("generation"),f.getAbsolutePath(),f.length()));
        JSONObject done=new JSONObject(item.toString()).put("path",f.getAbsolutePath()).put("status","done"); done.remove("generation"); return done;
    }
    private JSONObject doneHlsPackage(String show,String ep) throws Exception {
        JSONObject item=enqueueDone(show,ep,"hls");
        File folder=new File(downloadsRoot(),"hls-"+item.getString("id")); assertTrue(folder.mkdirs()||folder.isDirectory());
        Files.write(new File(folder,"segment.ts").toPath(),new byte[]{0x47,1,2,3});
        File manifest=new File(folder,"index.m3u8");
        Files.write(manifest.toPath(),"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nsegment.ts\n#EXT-X-ENDLIST\n".getBytes(StandardCharsets.UTF_8));
        assertTrue(queue.complete(item.getString("id"),item.getLong("generation"),manifest.getAbsolutePath(),manifest.length()));
        JSONObject done=new JSONObject(item.toString()).put("path",manifest.getAbsolutePath()).put("status","done"); done.remove("generation"); return done;
    }

    private View byTag(View v,String tag){
        if(tag.equals(v.getTag()))return v;
        if(v instanceof ViewGroup)for(int i=0;i<((ViewGroup)v).getChildCount();i++){View found=byTag(((ViewGroup)v).getChildAt(i),tag);if(found!=null)return found;}
        return null;
    }
    private void assertRowStartsPlayback(JSONObject item){
        FakeEngine fake=new FakeEngine();
        PhoneOfflinePlayerActivity.setEngineFactoryForTests((owner,view)->fake);
        String wantedId=item.optString("id");
        try(ActivityScenario<PhoneOfflinePlayerActivity> scenario=ActivityScenario.launch(new Intent(context,PhoneOfflinePlayerActivity.class).putExtra("id",wantedId))){
            scenario.onActivity(activity->{
                assertEquals("tapping the downloaded row must start this episode on the real filesDir",wantedId,fake.id);
                assertTrue(fake.playing);
                View error=byTag(activity.findViewById(android.R.id.content),"offline-error");
                assertNotNull(error);
                assertEquals("",((TextView)error).getText().toString());
            });
        }finally{
            PhoneOfflinePlayerActivity.setEngineFactoryForTests(null);
        }
    }

    @Test public void realMp4RowOnRealFilesDirStartsOfflinePlayback() throws Exception {
        JSONObject item=doneMp4("real-mp4","1");
        assertFalse(PhoneOfflinePlaylist.allowedFiles(context,item).isEmpty());
        assertRowStartsPlayback(item);
    }

    @Test public void legacyHlsPackageRowOnRealFilesDirStartsOfflinePlayback() throws Exception {
        JSONObject item=doneHlsPackage("real-hls","2");
        assertEquals(2,PhoneOfflinePlaylist.allowedFiles(context,item).size());
        assertRowStartsPlayback(item);
    }

    @Test public void realSymlinkInsideDownloadsIsStillRejected() throws Exception {
        JSONObject item=doneMp4("real-link","1");
        File outside=new File(context.getFilesDir(),"outside-secret.mp4");
        Files.write(outside.toPath(),new byte[]{9,9,9});
        File link=new File(downloadsRoot(),"linked-"+item.getString("id")+".mp4");
        android.system.Os.symlink(outside.getAbsolutePath(),link.getAbsolutePath());
        try{
            JSONObject row=new JSONObject(item.toString()).put("path",link.getAbsolutePath());
            PhoneOfflinePlaylist.allowedFiles(context,row); fail("a real symlink inside Downloads must still be rejected");
        }catch(java.io.IOException expected){
            String m=String.valueOf(expected.getMessage());
            assertTrue(m,m.contains("符号链接")||m.contains("不在下载目录内"));
        }finally{
            assertTrue(link.delete()); assertTrue(outside.delete());
        }
    }
}
