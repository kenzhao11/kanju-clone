package org.dpdns.zhuiju;

import static org.junit.Assert.*;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileOutputStream;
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
        String id; boolean playing, released; long loadedPosition, seekTo=-1, duration=120000;
        public void load(JSONObject item, long p){ id=item.optString("id"); loadedPosition=p; }
        public void play(){ playing=true; }
        public void pause(){ playing=false; }
        public void seek(long p){ seekTo=p; loadedPosition=p; }
        public void speed(float s){}
        public long position(){ return loadedPosition; }
        public long duration(){ return duration; }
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

    @Test public void bottomControlsVisibleWithHeightInPortraitAndLandscapeAndSeekWorks() throws Exception {
        JSONObject item=doneMp4("real-bottom","1");
        FakeEngine fake=new FakeEngine();
        PhoneOfflinePlayerActivity.setEngineFactoryForTests((owner,view)->fake);
        View[] views=new View[4]; PhoneOfflinePlayerActivity[] activityRef=new PhoneOfflinePlayerActivity[1];
        try(ActivityScenario<PhoneOfflinePlayerActivity> scenario=ActivityScenario.launch(new Intent(context,PhoneOfflinePlayerActivity.class).putExtra("id",item.optString("id")))){
            scenario.onActivity(activity->{
                activityRef[0]=activity;
                View root=activity.findViewById(android.R.id.content);
                views[0]=byTag(root,"offline-play");views[1]=byTag(root,"offline-progress");views[2]=byTag(root,"offline-clock");views[3]=byTag(root,"offline-list");
            });
            InstrumentationRegistry.getInstrumentation().waitForIdleSync();
            // Pause first so the 4s auto-hide cannot hide the controls mid-assert.
            InstrumentationRegistry.getInstrumentation().runOnMainSync(()->views[0].performClick());
            assertFalse("play button must pause",fake.playing);
            assertBottomRowShown(views,"portrait small window");
            InstrumentationRegistry.getInstrumentation().runOnMainSync(()->activityRef[0].setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE));
            awaitLayout(views,"landscape fullscreen");
            assertBottomRowShown(views,"landscape fullscreen");
            InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
                android.widget.SeekBar bar=(android.widget.SeekBar)views[1];
                bar.setProgress(600);
                try{android.widget.SeekBar.OnSeekBarChangeListener listener=null;Class<?> c=bar.getClass();while(c!=null&&listener==null){for(java.lang.reflect.Field f:c.getDeclaredFields())if(android.widget.SeekBar.OnSeekBarChangeListener.class.isAssignableFrom(f.getType())){f.setAccessible(true);listener=(android.widget.SeekBar.OnSeekBarChangeListener)f.get(bar);break;}c=c.getSuperclass();}assertNotNull(listener);listener.onStartTrackingTouch(bar);listener.onStopTrackingTouch(bar);}
                catch(Exception e){throw new AssertionError(e);}
            });
            assertEquals("dragging progress to 60% must seek the engine",72000,fake.seekTo);
            InstrumentationRegistry.getInstrumentation().runOnMainSync(()->views[0].performClick());
            assertTrue("play button must resume after seek",fake.playing);
            assertEquals(72000,fake.loadedPosition);
        }finally{
            PhoneOfflinePlayerActivity.setEngineFactoryForTests(null);
        }
    }

    private void assertBottomRowShown(View[] views,String where){
        String[] tags={"offline-play","offline-progress","offline-clock"};
        for(int i=0;i<3;i++){
            View v=views[i]; assertNotNull(where+": "+tags[i]+" must exist",v);
            assertTrue(where+": "+tags[i]+" must be shown (own visibility "+v.getVisibility()+"), bounds "+v.getWidth()+"x"+v.getHeight(),v.isShown());
            assertTrue(where+": "+tags[i]+" height must be >0, was "+v.getHeight()+" (width "+v.getWidth()+") [chain: "+boundsChain(v)+"]",v.getHeight()>0);
        }
        assertTrue(where+": progress width must be >0, was "+views[1].getWidth(),views[1].getWidth()>0);
        View row=(View)views[0].getParent(); assertNotNull(where+": bottom row must exist",row);
        assertTrue(where+": bottom row height must be >0, was "+row.getHeight(),row.getHeight()>0);
    }
    private String boundsChain(View v){StringBuilder sb=new StringBuilder();View cur=v;while(cur!=null){sb.append(cur.getClass().getSimpleName()).append('#').append(cur.getTag()).append('=').append(cur.getWidth()).append('x').append(cur.getHeight()).append('@').append(cur.getTop()).append(cur.getVisibility()==View.VISIBLE?"":"(vis"+cur.getVisibility()+")").append(" <- ");if("offline-controls".equals(cur.getTag())&&cur instanceof ViewGroup){sb.append(" controlsChildren[");ViewGroup g=(ViewGroup)cur;for(int i=0;i<g.getChildCount();i++){View ch=g.getChildAt(i);sb.append(ch.getClass().getSimpleName()).append('#').append(ch.getTag()).append('=').append(ch.getWidth()).append('x').append(ch.getHeight()).append('@').append(ch.getTop());if(ch instanceof ViewGroup){sb.append('(');ViewGroup cg=(ViewGroup)ch;for(int j=0;j<cg.getChildCount();j++){View c2=cg.getChildAt(j);sb.append(c2.getClass().getSimpleName()).append('#').append(c2.getTag()).append('=').append(c2.getWidth()).append('x').append(c2.getHeight()).append('@').append(c2.getTop()).append(',');}sb.append(')');}sb.append(", ");}sb.append("] ");}cur=cur.getParent() instanceof View?(View)cur.getParent():null;}return sb.toString();}
    private void awaitLayout(View[] views,String where) throws Exception {
        long deadline=System.currentTimeMillis()+8000;
        boolean[] ok=new boolean[1];
        while(true){
            InstrumentationRegistry.getInstrumentation().waitForIdleSync();
            InstrumentationRegistry.getInstrumentation().runOnMainSync(()->ok[0]=views[0]!=null&&views[1]!=null&&views[2]!=null&&views[0].getHeight()>0&&views[1].getHeight()>0&&views[2].getHeight()>0);
            if(ok[0])return;
            if(System.currentTimeMillis()>deadline)fail("timeout waiting for laid-out bottom row in "+where+": play="+(views[0]==null?"null":views[0].getWidth()+"x"+views[0].getHeight())+" progress="+(views[1]==null?"null":views[1].getWidth()+"x"+views[1].getHeight())+" clock="+(views[2]==null?"null":views[2].getWidth()+"x"+views[2].getHeight()));
            Thread.sleep(100);
        }
    }

    @Test public void clockShowsCombinedTimeWithSeparatorAndIsFullyOnScreenInPortraitAndLandscape() throws Exception {
        JSONObject item=doneMp4("real-clock","1");
        FakeEngine fake=new FakeEngine();
        PhoneOfflinePlayerActivity.setEngineFactoryForTests((owner,view)->fake);
        TextView[] clockRef=new TextView[1]; PhoneOfflinePlayerActivity[] activityRef=new PhoneOfflinePlayerActivity[1];
        try(ActivityScenario<PhoneOfflinePlayerActivity> scenario=ActivityScenario.launch(new Intent(context,PhoneOfflinePlayerActivity.class).putExtra("id",item.optString("id")))){
            scenario.onActivity(activity->{ activityRef[0]=activity; clockRef[0]=(TextView)byTag(activity.findViewById(android.R.id.content),"offline-clock"); });
            InstrumentationRegistry.getInstrumentation().waitForIdleSync();
            InstrumentationRegistry.getInstrumentation().runOnMainSync(()->byTag(activityRef[0].findViewById(android.R.id.content),"offline-play").performClick());
            assertFalse(fake.playing);
            fake.loadedPosition=1567000; fake.duration=3163000;
            refreshClock(activityRef[0]);
            assertClockLabelOnScreen(clockRef[0],"26:07 / 52:43","portrait small window");
            captureWindow(activityRef[0],"clock-portrait.png");
            InstrumentationRegistry.getInstrumentation().runOnMainSync(()->activityRef[0].setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE));
            awaitClockLayout(clockRef[0],"landscape fullscreen",1500);
            refreshClock(activityRef[0]);
            assertClockLabelOnScreen(clockRef[0],"26:07 / 52:43","landscape fullscreen");
            captureWindow(activityRef[0],"clock-landscape.png");
        }finally{ PhoneOfflinePlayerActivity.setEngineFactoryForTests(null); }
    }
    private void captureWindow(PhoneOfflinePlayerActivity activity,String name) throws Exception {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            try{
                View root=activity.getWindow().getDecorView();
                Bitmap bmp=Bitmap.createBitmap(root.getWidth(),root.getHeight(),Bitmap.Config.ARGB_8888);
                root.draw(new Canvas(bmp));
                File dir=context.getExternalFilesDir(null); assertNotNull(dir);
                try(FileOutputStream out=new FileOutputStream(new File(dir,name))){ bmp.compress(Bitmap.CompressFormat.PNG,100,out); }
                bmp.recycle();
            }catch(Exception e){throw new AssertionError(e);}
        });
    }
    private void refreshClock(PhoneOfflinePlayerActivity activity) throws Exception {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            try{java.lang.reflect.Method m=PhoneOfflinePlayerActivity.class.getDeclaredMethod("updateProgress");m.setAccessible(true);m.invoke(activity);}
            catch(Exception e){throw new AssertionError(e);}
        });
    }
    private void awaitClockLayout(TextView clock,String where,int minRootWidth) throws Exception {
        long deadline=System.currentTimeMillis()+8000;
        while(true){ InstrumentationRegistry.getInstrumentation().waitForIdleSync();
            boolean[] ok=new boolean[1]; String[] diag=new String[1];
            InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
                if(clock==null){ok[0]=false;return;}
                int[] loc=new int[2]; clock.getLocationOnScreen(loc);
                View root=clock.getRootView(); int[] rootLoc=new int[2]; if(root!=null)root.getLocationOnScreen(rootLoc);
                int rootW=root==null?0:root.getWidth();
                diag[0]="clock="+loc[0]+"+"+clock.getWidth()+" root="+rootLoc[0]+"+"+rootW+" metricsW="+context.getResources().getDisplayMetrics().widthPixels;
                ok[0]=clock.getWidth()>0&&clock.getHeight()>0&&clock.isShown()&&rootW>=minRootWidth&&loc[0]+clock.getWidth()<=rootLoc[0]+rootW;
            });
            if(ok[0])return;
            if(System.currentTimeMillis()>deadline)fail("timeout waiting for settled clock layout in "+where+": "+diag[0]);
            Thread.sleep(100);
        }
    }
    private void assertClockLabelOnScreen(TextView clock,String expected,String where){
        assertNotNull(where+": offline-clock must exist",clock);
        assertEquals(where+": offline-clock must show position / duration in one label, was: "+clock.getText(),expected,clock.getText().toString());
        assertTrue(where+": clock text must contain the separator",clock.getText().toString().contains(" / "));
        assertTrue(where+": clock must be shown",clock.isShown());
        assertTrue(where+": clock height must be >0, was "+clock.getHeight(),clock.getHeight()>0);
        float longest=clock.getPaint().measureText("0:00:00 / 0:00:00");
        assertTrue(where+": clock width "+clock.getWidth()+" must fit longest format "+longest+" plus padding",clock.getWidth()>=longest+clock.getPaddingLeft()+clock.getPaddingRight()-1);
        int[] loc=new int[2]; clock.getLocationOnScreen(loc);
        View root=clock.getRootView(); int[] rootLoc=new int[2]; if(root!=null)root.getLocationOnScreen(rootLoc);
        int screenRight=root==null?loc[0]+clock.getWidth():rootLoc[0]+root.getWidth();
        assertTrue(where+": clock left must be on screen, was "+loc[0],loc[0]>=rootLoc[0]);
        assertTrue(where+": clock right must be on screen, right="+(loc[0]+clock.getWidth())+" windowRight="+screenRight+" rootW="+(root==null?0:root.getWidth())+" metricsW="+context.getResources().getDisplayMetrics().widthPixels,loc[0]+clock.getWidth()<=screenRight);
        assertTrue(where+": clock must not wrap, lines="+clock.getLineCount(),clock.getLineCount()<=1);
    }

    @Test public void manualFullscreenStaysFullscreenWhileDeviceAngleStaysPortrait() throws Exception {
        JSONObject item=doneMp4("real-manual-full","1");
        FakeEngine fake=new FakeEngine();
        PhoneOfflinePlayerActivity.setEngineFactoryForTests((owner,view)->fake);
        try(ActivityScenario<PhoneOfflinePlayerActivity> scenario=ActivityScenario.launch(new Intent(context,PhoneOfflinePlayerActivity.class).putExtra("id",item.optString("id")))){
            InstrumentationRegistry.getInstrumentation().waitForIdleSync();
            scenario.onActivity(activity->{
                View root=activity.findViewById(android.R.id.content);
                View list=byTag(root,"offline-list");
                byTag(root,"offline-fullscreen").performClick();
                assertEquals(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE,activity.getRequestedOrientation());
                assertEquals(View.GONE,list.getVisibility());
                activity.onDeviceAngle(0); activity.onDeviceAngle(10);
                assertEquals("manual fullscreen must stay held while the device itself is still portrait",View.GONE,list.getVisibility());
                assertEquals(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE,activity.getRequestedOrientation());
            });
        }finally{
            PhoneOfflinePlayerActivity.setEngineFactoryForTests(null);
        }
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
