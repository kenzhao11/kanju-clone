package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.*;
import android.view.*;
import android.widget.*;
import java.io.File;
import java.nio.file.Files;
import org.json.*;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.*;
import org.robolectric.annotation.Config;

@androidx.annotation.OptIn(markerClass=androidx.media3.common.util.UnstableApi.class)
@RunWith(RobolectricTestRunner.class)
@Config(sdk=28)
public class PhoneOfflinePlayerTest {
    private Context context;
    private PhoneDownloadQueue queue;
    @Before public void setup()throws Exception{java.lang.reflect.Field cache=androidx.core.content.FileProvider.class.getDeclaredField("sCache");cache.setAccessible(true);((java.util.Map<?,?>)cache.get(null)).clear();context=RuntimeEnvironment.getApplication();context.deleteDatabase("phone-downloads.db");queue=new PhoneDownloadQueue(context,false);}
    @After public void close(){PhoneOfflinePlayerActivity.setEngineFactoryForTests(null);PhoneDownloadWorker.setTestSymlinkChecker(null);queue.close();}
    private JSONObject done(String show,String ep,String suffix)throws Exception{
        JSONObject item=queue.enqueue(new JSONObject().put("showId",show).put("epKey",ep).put("title","离线测试剧").put("epLabel","第"+ep+"集").put("url","https://media.example/a.mp4").put("kind","mp4").put("verified",true));
        JSONArray claimed=queue.claim();long gen=0;for(int i=0;i<claimed.length();i++)if(item.getString("id").equals(claimed.getJSONObject(i).getString("id")))gen=claimed.getJSONObject(i).getLong("generation");
        File root=new File(context.getFilesDir(),"Downloads");assertTrue(root.mkdirs()||root.isDirectory());File f=new File(root,item.getString("id")+suffix);Files.write(f.toPath(),new byte[]{1,2,3});assertTrue(queue.complete(item.getString("id"),gen,f.getAbsolutePath(),3));return new JSONObject(item.toString()).put("path",f.getAbsolutePath()).put("status","done");
    }
    @Test public void libraryCompletedEpisodeTapOpensNativePlayerWithoutExternalChooser()throws Exception{
        JSONObject item=done("entry-show","1",".mp4");
        org.robolectric.android.controller.ActivityController<PhoneDownloadLibraryActivity> c=Robolectric.buildActivity(PhoneDownloadLibraryActivity.class).setup();
        try{ListView shows=findList(c.get().findViewById(android.R.id.content));shows.performItemClick(shows.getAdapter().getView(0,null,shows),0,0);ListView episodes=findList(c.get().findViewById(android.R.id.content));episodes.performItemClick(episodes.getAdapter().getView(0,null,episodes),0,0);
            Intent launch=Shadows.shadowOf(c.get()).getNextStartedActivity();assertNotNull("completed episode tap must launch a native offline player",launch);assertNotNull(launch.getComponent());assertEquals("org.dpdns.zhuiju.PhoneOfflinePlayerActivity",launch.getComponent().getClassName());assertEquals(item.getString("id"),launch.getStringExtra("id"));assertNull(launch.getData());
        }finally{c.pause().stop().destroy();}
    }
    @Test public void playlistExcludesMissingUnfinishedOutsideAndOtherShowsAndSortsNumerically()throws Exception{
        done("show","10",".mp4");JSONObject two=done("show","2",".mkv"),missing=done("show","3",".ts");assertTrue(new File(missing.getString("path")).delete());done("other","1",".mp4");
        queue.enqueue(new JSONObject().put("showId","show").put("epKey","4").put("url","https://media.example/a.mp4").put("kind","mp4").put("verified",true));
        Class<?> type;try{type=Class.forName("org.dpdns.zhuiju.PhoneOfflinePlaylist");}catch(ClassNotFoundException e){fail("native offline playlist must exist before playback can be offered");return;}
        java.lang.reflect.Method method=type.getDeclaredMethod("load",Context.class,JSONArray.class,String.class);method.setAccessible(true);JSONArray list=(JSONArray)method.invoke(null,context,queue.snapshot(),"show");assertEquals(2,list.length());assertEquals(two.getString("id"),list.getJSONObject(0).getString("id"));assertEquals("10",list.getJSONObject(1).getString("epKey"));
    }
    static class FakeEngine implements PhoneOfflinePlayerActivity.Engine {
        String id;long position,duration=120000;float speed;boolean playing,released;long loadedPosition;
        public void load(JSONObject item,long p){id=item.optString("id");loadedPosition=p;position=p;}
        public void play(){playing=true;}public void pause(){playing=false;}public void seek(long p){position=p;}public void speed(float s){speed=s;}
        public long position(){return position;}public long duration(){return duration;}public boolean playing(){return playing;}public void release(){released=true;}
    }
    private org.robolectric.android.controller.ActivityController<PhoneOfflinePlayerActivity> launch(JSONObject item,FakeEngine fake)throws Exception{PhoneOfflinePlayerActivity.setEngineFactoryForTests((owner,view)->fake);return Robolectric.buildActivity(PhoneOfflinePlayerActivity.class,new Intent(context,PhoneOfflinePlayerActivity.class).putExtra("id",item.getString("id"))).setup();}
    private View tagged(android.app.Activity a,String tag){return a.findViewById(android.R.id.content).findViewWithTag(tag);}
    @Test public void controlsUseNineSpeedsPreservePauseAndApplyThreeDistinctResizeModes()throws Exception{
        JSONObject item=done("controls","1",".mp4");FakeEngine fake=new FakeEngine();var c=launch(item,fake);
        try{tagged(c.get(),"offline-play").performClick();assertFalse(fake.playing);tagged(c.get(),"offline-speed").performClick();android.app.AlertDialog dialog=org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog();assertEquals(9,dialog.getListView().getAdapter().getCount());dialog.getListView().performItemClick(null,8,8);assertEquals(3f,fake.speed,0f);assertFalse("speed change must not resume paused playback",fake.playing);
            androidx.media3.ui.PlayerView video=findVideo(c.get().findViewById(android.R.id.content));assertEquals(androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FIT,video.getResizeMode());tagged(c.get(),"offline-mode").performClick();assertEquals(androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FILL,video.getResizeMode());tagged(c.get(),"offline-mode").performClick();assertEquals(androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_ZOOM,video.getResizeMode());
        }finally{c.pause().stop().destroy();}
    }
    @Test public void changingEpisodesSavesTheirSeparatePositionsAndEndingMovesOnlyToLocalNext()throws Exception{
        JSONObject one=done("switch","1",".mp4"),two=done("switch","3",".mp4");FakeEngine fake=new FakeEngine();var c=launch(one,fake);
        try{fake.position=42000;tagged(c.get(),"offline-next").performClick();assertEquals(two.getString("id"),fake.id);fake.position=17000;tagged(c.get(),"offline-previous").performClick();assertEquals(42000,fake.loadedPosition);c.get().playbackEnded();assertEquals(two.getString("id"),fake.id);assertEquals(17000,fake.loadedPosition);c.get().playbackEnded();assertFalse(fake.playing);assertEquals(0,fake.position);tagged(c.get(),"offline-previous").performClick();assertEquals(0,fake.loadedPosition);
        }finally{c.pause().stop().destroy();assertTrue(fake.released);}
    }
    @Test public void backgroundStopsAndPersistsWhileBackExitsFullscreenBeforeClosing()throws Exception{
        JSONObject item=done("lifecycle","1",".mp4");FakeEngine fake=new FakeEngine();var c=launch(item,fake);
        fake.position=31000;tagged(c.get(),"offline-fullscreen").performClick();assertEquals(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE,c.get().getRequestedOrientation());c.get().onBackPressed();assertFalse(c.get().isFinishing());assertEquals(View.VISIBLE,tagged(c.get(),"offline-list").getVisibility());c.pause().stop();assertFalse(fake.playing);c.destroy();assertTrue(fake.released);
        FakeEngine reopened=new FakeEngine();var again=launch(item,reopened);try{assertEquals(31000,reopened.loadedPosition);again.get().onBackPressed();assertTrue(again.get().isFinishing());}finally{again.pause().stop().destroy();}
    }
    @Test public void offlineDataSourceRefusesHttpsUnlistedAndOutsidePrivateFiles()throws Exception{
        JSONObject item=done("source","1",".mp4");java.util.Set<String> allowed=PhoneOfflinePlaylist.allowedFiles(context,item);androidx.media3.datasource.DataSource source=PhoneOfflinePlayerActivity.localSource(context,allowed).createDataSource();
        for(android.net.Uri uri:new android.net.Uri[]{android.net.Uri.parse("https://media.example/a.mp4"),android.net.Uri.fromFile(new File(context.getFilesDir(),"private.mp4")),android.net.Uri.fromFile(new File(new File(context.getFilesDir(),"Downloads"),"unlisted.mp4"))}){try{source.open(new androidx.media3.datasource.DataSpec(uri));fail("must reject "+uri.getScheme());}catch(java.io.IOException expected){}finally{source.close();}}
        assertEquals(3,source.open(new androidx.media3.datasource.DataSpec(android.net.Uri.fromFile(new File(item.getString("path"))))));source.close();
    }
    @Test public void localHlsPlaylistRejectsRemoteAndMissingResources()throws Exception{
        JSONObject item=done("hls","1",".mp4");File folder=new File(new File(context.getFilesDir(),"Downloads"),"hls-"+item.getString("id"));assertTrue(folder.mkdirs()||folder.isDirectory());File manifest=new File(folder,"index.m3u8");JSONObject row=new JSONObject(item.toString()).put("kind","hls").put("path",manifest.getAbsolutePath());
        for(String resource:new String[]{"https://media.example/segment.ts","missing.ts","../outside.ts"}){Files.write(manifest.toPath(),("#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n"+resource+"\n#EXT-X-ENDLIST\n").getBytes(java.nio.charset.StandardCharsets.UTF_8));try{PhoneOfflinePlaylist.allowedFiles(context,row);fail("must reject incomplete or remote HLS");}catch(java.io.IOException expected){}}
        File segment=new File(folder,"segment.ts");Files.write(segment.toPath(),new byte[]{1,2,3});Files.write(manifest.toPath(),"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nsegment.ts\n#EXT-X-ENDLIST\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));assertEquals(2,PhoneOfflinePlaylist.allowedFiles(context,row).size());
    }
    @Test public void orientationExitDoesNotImmediatelyReenterUntilDeviceReturnsPortrait()throws Exception{
        JSONObject item=done("rotation","1",".mp4");FakeEngine fake=new FakeEngine();var c=launch(item,fake);
        try{java.lang.reflect.Method angle=PhoneOfflinePlayerActivity.class.getDeclaredMethod("onDeviceAngle",int.class);angle.setAccessible(true);angle.invoke(c.get(),90);assertEquals(View.GONE,tagged(c.get(),"offline-list").getVisibility());c.get().onBackPressed();android.content.res.Configuration forcedPortrait=new android.content.res.Configuration(c.get().getResources().getConfiguration());forcedPortrait.orientation=android.content.res.Configuration.ORIENTATION_PORTRAIT;c.get().onConfigurationChanged(forcedPortrait);angle.invoke(c.get(),90);assertEquals(View.VISIBLE,tagged(c.get(),"offline-list").getVisibility());angle.invoke(c.get(),0);angle.invoke(c.get(),270);assertEquals(View.GONE,tagged(c.get(),"offline-list").getVisibility());angle.invoke(c.get(),0);assertEquals(View.VISIBLE,tagged(c.get(),"offline-list").getVisibility());
        }finally{c.pause().stop().destroy();}
    }
    @Test public void defaultMedia3AdapterUsesLocalItemAndRestoresProgressOnlyAwayFromTail()throws Exception{
        JSONObject item=done("media3","1",".mp4");
        var c=Robolectric.buildActivity(PhoneOfflinePlayerActivity.class,new Intent(context,PhoneOfflinePlayerActivity.class).putExtra("id",item.getString("id"))).create();
        try{androidx.media3.ui.PlayerView view=findVideo(c.get().findViewById(android.R.id.content));androidx.media3.common.Player player=view.getPlayer();assertNotNull("default production adapter must attach actual Media3 player",player);assertEquals("file",player.getCurrentMediaItem().localConfiguration.uri.getScheme());assertEquals(item.getString("id"),player.getCurrentMediaItem().mediaId);assertEquals(1f,player.getPlaybackParameters().speed,0f);assertEquals(androidx.media3.common.C.USAGE_MEDIA,player.getAudioAttributes().usage);
            java.lang.reflect.Method resume=PhoneOfflinePlayerActivity.class.getDeclaredMethod("resumePosition",long.class,long.class);resume.setAccessible(true);assertEquals(0L,resume.invoke(null,4000L,120000L));assertEquals(31000L,resume.invoke(null,31000L,120000L));assertEquals(0L,resume.invoke(null,115000L,120000L));
        }finally{c.destroy();}
    }
    @Test public void trustedOnlineSpeedMessageSharesNineStepPreferenceWithOffline()throws Exception{
        var controller=Robolectric.buildActivity(PhoneActivity.class).setup();
        try{java.lang.reflect.Method accept=PhoneActivity.class.getDeclaredMethod("isAcceptedBridgeMessage",String.class,boolean.class,JSONObject.class);accept.setAccessible(true);JSONObject message=new JSONObject().put("action","offlineSpeed").put("speed",0.75);assertEquals(true,accept.invoke(null,"https://zhuiju.dpdns.org",true,message));assertEquals(false,accept.invoke(null,"https://evil.example",true,message));assertEquals(false,accept.invoke(null,"https://zhuiju.dpdns.org",false,message));assertEquals(false,accept.invoke(null,"https://zhuiju.dpdns.org",true,new JSONObject().put("action","offlineSpeed").put("speed",4)));
            java.lang.reflect.Method handle=PhoneActivity.class.getDeclaredMethod("handleDownloadMessage",JSONObject.class);handle.setAccessible(true);handle.invoke(controller.get(),message);assertEquals(0.75f,context.getSharedPreferences("phone-offline-player",Context.MODE_PRIVATE).getFloat("kj-speed",1f),0f);
            context.getSharedPreferences("phone-offline-player",Context.MODE_PRIVATE).edit().putFloat("kj-speed",2.5f).commit();handle.invoke(controller.get(),new JSONObject().put("action","downloadSync").put("speed",1));assertEquals("page reload must not overwrite newer native preference",2.5f,context.getSharedPreferences("phone-offline-player",Context.MODE_PRIVATE).getFloat("kj-speed",1f),0f);
        }finally{controller.pause().stop().destroy();}
    }
    @Test public void failedEpisodeSwitchKeepsEngineIdentityAndDoesNotWriteTargetProgress()throws Exception{
        JSONObject one=done("switch-failure","1",".mp4"),two=done("switch-failure","2",".mp4");FakeEngine fake=new FakeEngine();var c=launch(one,fake);
        String targetKey="progress:"+android.net.Uri.encode(two.getString("showId"))+"|"+android.net.Uri.encode(two.getString("epKey"));
        var prefs=context.getSharedPreferences("phone-offline-player",Context.MODE_PRIVATE);prefs.edit().putLong(targetKey,19000).commit();
        try{fake.position=42000;assertTrue(new File(two.getString("path")).delete());tagged(c.get(),"offline-next").performClick();assertEquals(one.getString("id"),fake.id);assertFalse(fake.playing);c.pause().stop();assertEquals("failed switch must not overwrite the unavailable episode with the old engine position",19000,prefs.getLong(targetKey,-1));
            android.os.Bundle saved=new android.os.Bundle();c.saveInstanceState(saved);assertEquals("saved identity must still match the loaded engine",one.getString("id"),saved.getString("id"));tagged(c.get(),"offline-play").performClick();assertEquals(one.getString("id"),fake.id);
        }finally{c.destroy();}
    }
    @Test public void stoppingDuringRealMedia3PreparationPreservesSavedResumePosition()throws Exception{
        JSONObject item=done("pending-resume","1",".mp4");String key="progress:"+android.net.Uri.encode(item.getString("showId"))+"|"+android.net.Uri.encode(item.getString("epKey"));var prefs=context.getSharedPreferences("phone-offline-player",Context.MODE_PRIVATE);prefs.edit().putLong(key,42000).commit();
        var c=Robolectric.buildActivity(PhoneOfflinePlayerActivity.class,new Intent(context,PhoneOfflinePlayerActivity.class).putExtra("id",item.getString("id"))).create().start().resume();
        try{var player=findVideo(c.get().findViewById(android.R.id.content)).getPlayer();assertNotNull(player);assertEquals(0,player.getCurrentPosition());assertNotEquals(androidx.media3.common.Player.STATE_READY,player.getPlaybackState());c.pause().stop();assertEquals("preparing position zero must not erase the saved resume",42000,prefs.getLong(key,-1));}
        finally{c.destroy();}assertEquals("destroy before READY must also retain the resume",42000,prefs.getLong(key,-1));
    }
    @Test public void physicalRotationExitLockSurvivesActivityRecreation()throws Exception{
        JSONObject item=done("recreated-rotation","1",".mp4");var c=launch(item,new FakeEngine());
        try{c.get().onDeviceAngle(90);c.get().onBackPressed();assertEquals(View.VISIBLE,tagged(c.get(),"offline-list").getVisibility());c.recreate();c.get().onDeviceAngle(90);assertEquals("recreation while still landscape must retain the physical portrait unlock requirement",View.VISIBLE,tagged(c.get(),"offline-list").getVisibility());c.get().onDeviceAngle(0);c.get().onDeviceAngle(90);assertEquals(View.GONE,tagged(c.get(),"offline-list").getVisibility());}
        finally{c.pause().stop().destroy();}
    }
    @Test public void webViewPlayLocalMessageOpensNativeOfflinePlayerForRelativePath()throws Exception{
        JSONObject item=done("webview-play","2",".mp4");
        var controller=Robolectric.buildActivity(PhoneActivity.class).setup();
        try{java.lang.reflect.Method handle=PhoneActivity.class.getDeclaredMethod("handleDownloadMessage",JSONObject.class);handle.setAccessible(true);
            handle.invoke(controller.get(),new JSONObject().put("action","playLocal").put("path","Downloads/"+new File(item.getString("path")).getName()));
            Intent launch=Shadows.shadowOf(controller.get()).getNextStartedActivity();assertNotNull("playLocal from the downloaded row must open the native offline player",launch);assertNotNull(launch.getComponent());assertEquals("org.dpdns.zhuiju.PhoneOfflinePlayerActivity",launch.getComponent().getClassName());assertEquals(item.getString("id"),launch.getStringExtra("id"));assertNull(launch.getData());
        }finally{controller.pause().stop().destroy();}
    }
    @Test public void webViewPlayLocalMessageOpensExactHlsPackageEpisodeNotFirstManifestName()throws Exception{
        JSONObject one=doneHlsPackage("hls-row","1"),two=doneHlsPackage("hls-row","2");
        var controller=Robolectric.buildActivity(PhoneActivity.class).setup();
        try{java.lang.reflect.Method handle=PhoneActivity.class.getDeclaredMethod("handleDownloadMessage",JSONObject.class);handle.setAccessible(true);
            handle.invoke(controller.get(),new JSONObject().put("action","playLocal").put("path","Downloads/hls-"+two.getString("id")+"/index.m3u8"));
            Intent launch=Shadows.shadowOf(controller.get()).getNextStartedActivity();assertNotNull("playLocal for a legacy HLS package row must open the native offline player",launch);assertEquals("org.dpdns.zhuiju.PhoneOfflinePlayerActivity",launch.getComponent().getClassName());assertEquals("the tapped second-episode package must win over the first index.m3u8",two.getString("id"),launch.getStringExtra("id"));
            handle.invoke(controller.get(),new JSONObject().put("action","playLocal").put("path","Downloads/"+new File(one.getString("path")).getName()));
            assertNull("a bare shared manifest name with no package folder must not guess an episode",Shadows.shadowOf(controller.get()).getNextStartedActivity());
        }finally{controller.pause().stop().destroy();}
    }
    private JSONObject doneHlsPackage(String show,String ep)throws Exception{
        JSONObject item=queue.enqueue(new JSONObject().put("showId",show).put("epKey",ep).put("title","离线测试剧").put("epLabel","第"+ep+"集").put("url","https://media.example/a.m3u8").put("kind","hls").put("verified",true));
        JSONArray claimed=queue.claim();long gen=0;for(int i=0;i<claimed.length();i++)if(item.getString("id").equals(claimed.getJSONObject(i).getString("id")))gen=claimed.getJSONObject(i).getLong("generation");
        File folder=new File(new File(context.getFilesDir(),"Downloads"),"hls-"+item.getString("id"));assertTrue(folder.mkdirs()||folder.isDirectory());File manifest=new File(folder,"index.m3u8");Files.write(manifest.toPath(),"#EXTM3U\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));assertTrue(queue.complete(item.getString("id"),gen,manifest.getAbsolutePath(),7));return new JSONObject(item.toString()).put("path",manifest.getAbsolutePath()).put("status","done");
    }
    @Test public void webViewExternalPlayMessageOpensSystemPlayerForDoneFile()throws Exception{
        JSONObject item=done("webview-external","1",".mp4");
        var controller=Robolectric.buildActivity(PhoneActivity.class).setup();
        try{java.lang.reflect.Method handle=PhoneActivity.class.getDeclaredMethod("handleDownloadMessage",JSONObject.class);handle.setAccessible(true);
            handle.invoke(controller.get(),new JSONObject().put("action","openInOtherPlayer").put("path","Downloads/"+new File(item.getString("path")).getName()));
            Intent launch=Shadows.shadowOf(controller.get()).getNextStartedActivity();assertNotNull("openInOtherPlayer must hand the done file to a system player",launch);assertEquals(Intent.ACTION_VIEW,launch.getAction());assertNotNull(launch.getData());assertEquals(context.getPackageName()+".downloads",launch.getData().getAuthority());assertTrue((launch.getFlags()&Intent.FLAG_GRANT_READ_URI_PERMISSION)!=0);
        }finally{controller.pause().stop().destroy();}
    }
    @Test public void bridgeAcceptsLocalPlaybackActionsOnlyWithPathFromTrustedOrigin()throws Exception{
        java.lang.reflect.Method accept=PhoneActivity.class.getDeclaredMethod("isAcceptedBridgeMessage",String.class,boolean.class,JSONObject.class);accept.setAccessible(true);
        assertEquals(true,accept.invoke(null,"https://zhuiju.dpdns.org",true,new JSONObject().put("action","playLocal").put("path","Downloads/a.mp4")));
        assertEquals(true,accept.invoke(null,"https://zhuiju.dpdns.org",true,new JSONObject().put("action","openInOtherPlayer").put("path","Downloads/a.mp4")));
        assertEquals(false,accept.invoke(null,"https://zhuiju.dpdns.org",true,new JSONObject().put("action","playLocal")));
        assertEquals(false,accept.invoke(null,"https://zhuiju.dpdns.org",true,new JSONObject().put("action","openInOtherPlayer").put("path","")));
        assertEquals(false,accept.invoke(null,"https://evil.example",true,new JSONObject().put("action","playLocal").put("path","Downloads/a.mp4")));
        assertEquals(false,accept.invoke(null,"https://zhuiju.dpdns.org",false,new JSONObject().put("action","playLocal").put("path","Downloads/a.mp4")));
    }
    private androidx.media3.ui.PlayerView findVideo(View v){if(v instanceof androidx.media3.ui.PlayerView)return (androidx.media3.ui.PlayerView)v;if(v instanceof ViewGroup)for(int i=0;i<((ViewGroup)v).getChildCount();i++){var found=findVideo(((ViewGroup)v).getChildAt(i));if(found!=null)return found;}return null;}
    private boolean isDescendant(View view,View ancestor){Object p=view.getParent();while(p instanceof View){if(p==ancestor)return true;p=((View)p).getParent();}return false;}
    @Test public void ancestorSymlinkAboveDownloadsDoesNotBlockPlaybackButSymlinkAtOrInsideDownloadsStillRejected()throws Exception{
        JSONObject item=done("ancestor-link","1",".mp4");
        File root=new File(context.getFilesDir(),"Downloads");File above=root.getParentFile();File file=new File(item.getString("path"));
        PhoneDownloadWorker.setTestSymlinkChecker(f->f.getAbsoluteFile().equals(above.getAbsoluteFile()));
        try{assertFalse("a symlink above Downloads (e.g. /data/user/0 on a real phone) must not block playback",PhoneOfflinePlaylist.allowedFiles(context,item).isEmpty());assertEquals(1,PhoneOfflinePlaylist.load(context,queue.snapshot(),"ancestor-link").length());}
        finally{PhoneDownloadWorker.setTestSymlinkChecker(null);}
        PhoneDownloadWorker.setTestSymlinkChecker(f->f.getAbsoluteFile().equals(root.getAbsoluteFile()));
        try{PhoneOfflinePlaylist.allowedFiles(context,item);fail("a symlink at the Downloads root itself must still be rejected");}catch(java.io.IOException expected){}finally{PhoneDownloadWorker.setTestSymlinkChecker(null);}
        PhoneDownloadWorker.setTestSymlinkChecker(f->f.getAbsoluteFile().equals(file.getAbsoluteFile()));
        try{PhoneOfflinePlaylist.allowedFiles(context,item);fail("a symlink file inside Downloads must still be rejected");}catch(java.io.IOException expected){}finally{PhoneDownloadWorker.setTestSymlinkChecker(null);}
    }
    @Test public void legacyHlsPackageAncestorSymlinkAboveDownloadsDoesNotBlockPlayback()throws Exception{
        JSONObject item=done("ancestor-hls","1",".mp4");File root=new File(context.getFilesDir(),"Downloads");File folder=new File(root,"hls-"+item.getString("id"));assertTrue(folder.mkdirs()||folder.isDirectory());File manifest=new File(folder,"index.m3u8");Files.write(manifest.toPath(),"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nsegment.ts\n#EXT-X-ENDLIST\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));Files.write(new File(folder,"segment.ts").toPath(),new byte[]{1,2,3});JSONObject row=new JSONObject(item.toString()).put("kind","hls").put("path",manifest.getAbsolutePath());
        PhoneDownloadWorker.setTestSymlinkChecker(f->f.getAbsoluteFile().equals(root.getParentFile().getAbsoluteFile()));
        try{assertEquals(2,PhoneOfflinePlaylist.allowedFiles(context,row).size());}finally{PhoneDownloadWorker.setTestSymlinkChecker(null);}
    }
    @Test public void loadLogsWhyEachCompletedRowWasRejected()throws Exception{
        JSONObject missing=done("log-reject","1",".mp4");assertTrue(new File(missing.getString("path")).delete());
        assertEquals(0,PhoneOfflinePlaylist.load(context,queue.snapshot(),"log-reject").length());
        boolean logged=false;for(org.robolectric.shadows.ShadowLog.LogItem log:org.robolectric.shadows.ShadowLog.getLogsForTag("ZhuijuOffline")){if(log.msg.contains(missing.getString("id"))&&log.msg.contains(missing.getString("path")))logged=true;}
        assertTrue("load() must Log.w each rejected row with id/path so a real phone logcat shows the blocking check",logged);
    }
    @Test public void launchErrorStatesRealRejectionReasonNotGenericMissing()throws Exception{
        JSONObject item=done("real-reason","1",".mp4");
        PhoneDownloadWorker.setTestSymlinkChecker(f->f.getAbsolutePath().equals(item.getString("path")));
        try{var c=Robolectric.buildActivity(PhoneOfflinePlayerActivity.class,new Intent(context,PhoneOfflinePlayerActivity.class).putExtra("id",item.getString("id"))).setup();
            try{String error=((TextView)tagged(c.get(),"offline-error")).getText().toString();assertTrue("error must state the real reason, was: "+error,error.contains("符号链接")||error.toLowerCase(java.util.Locale.ROOT).contains("link"));assertFalse("a linked file is not a missing file: "+error,error.contains("缺失"));}
            finally{c.pause().stop().destroy();}
        }finally{PhoneDownloadWorker.setTestSymlinkChecker(null);}
    }
    @Test public void controlsOverlayVideoStageWithTopAndBottomBarsAndTapTogglesThem()throws Exception{
        JSONObject item=done("overlay-ui","1",".mp4");FakeEngine fake=new FakeEngine();var c=launch(item,fake);
        try{View controls=tagged(c.get(),"offline-controls");assertNotNull("controls must overlay the video, not sit below it in a grey column",controls);assertEquals(View.VISIBLE,controls.getVisibility());
            View stage=tagged(c.get(),"offline-stage");assertNotNull(stage);assertTrue(isDescendant(controls,stage));androidx.media3.ui.PlayerView video=findVideo(c.get().findViewById(android.R.id.content));assertNotNull(video);assertTrue(isDescendant(video,stage));
            View play=tagged(c.get(),"offline-play");assertNotNull(play);assertFalse("play/pause must be an icon affordance, not a system grey Button",play instanceof Button);String playText=play instanceof TextView?((TextView)play).getText().toString():"";assertFalse("play/pause must not be the wrapping text label",playText.contains("播放/暂停"));
            assertNotNull(tagged(c.get(),"offline-back"));View title=tagged(c.get(),"offline-title");assertNotNull(title);assertTrue(isDescendant(title,stage));assertTrue(((TextView)title).getText().toString().contains(item.optString("epLabel")));
            controls.performClick();assertEquals("tapping the video area hides the control overlay",View.GONE,controls.getVisibility());
            controls.performClick();assertEquals("tapping again shows the control overlay",View.VISIBLE,controls.getVisibility());
        }finally{c.pause().stop().destroy();}
    }
    @Test public void controlsAutoHideWhilePlayingAndStayVisibleWhilePaused()throws Exception{
        JSONObject item=done("auto-hide","1",".mp4");FakeEngine fake=new FakeEngine();var c=launch(item,fake);
        try{View controls=tagged(c.get(),"offline-controls");assertNotNull(controls);assertTrue(fake.playing);
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(6));
            assertEquals("controls auto-hide after a few seconds of playback",View.GONE,controls.getVisibility());
            tagged(c.get(),"offline-play").performClick();assertFalse(fake.playing);assertEquals(View.VISIBLE,controls.getVisibility());
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(6));
            assertEquals("controls stay visible while paused",View.VISIBLE,controls.getVisibility());
        }finally{c.pause().stop().destroy();}
    }
    @Test public void bottomRowControlsAreLaidOutWithNonZeroHeightInPortraitAndFullscreen()throws Exception{
        JSONObject item=done("bottom-row","1",".mp4");FakeEngine fake=new FakeEngine();var c=launch(item,fake);
        try{assertBottomRowLaidOut(c.get(),1080,1920,"portrait small window");
            tagged(c.get(),"offline-fullscreen").performClick();
            assertBottomRowLaidOut(c.get(),1920,1080,"landscape fullscreen");
            SeekBar bar=(SeekBar)tagged(c.get(),"offline-progress");bar.setProgress(500);var listener=seekListener(bar);listener.onStartTrackingTouch(bar);listener.onStopTrackingTouch(bar);assertEquals("dragging the seek bar to the middle must seek the engine",60000,fake.position);
        }finally{c.pause().stop().destroy();}
    }
    private void assertBottomRowLaidOut(android.app.Activity a,int w,int h,String where){
        View content=a.findViewById(android.R.id.content);
        content.measure(View.MeasureSpec.makeMeasureSpec(w,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(h,View.MeasureSpec.EXACTLY));
        content.layout(0,0,content.getMeasuredWidth(),content.getMeasuredHeight());
        for(String tag:new String[]{"offline-play","offline-progress","offline-clock"}){
            View v=tagged(a,tag);assertNotNull(where+": "+tag+" must exist",v);
            assertEquals(where+": "+tag+" must be visible",View.VISIBLE,v.getVisibility());
            assertTrue(where+": "+tag+" height must be >0, was "+v.getHeight()+" (width "+v.getWidth()+")",v.getHeight()>0);
        }
        View bar=tagged(a,"offline-progress");assertTrue(where+": progress width must be >0, was "+bar.getWidth(),bar.getWidth()>0);
        View row=(View)tagged(a,"offline-play").getParent();assertNotNull(where+": bottom row must exist",row);assertTrue(where+": bottom row height must be >0, was "+row.getHeight(),row.getHeight()>0);
    }
    @Test public void manualFullscreenStaysFullscreenWhileDeviceAngleStaysPortrait()throws Exception{
        JSONObject item=done("manual-full","1",".mp4");FakeEngine fake=new FakeEngine();var c=launch(item,fake);
        try{tagged(c.get(),"offline-fullscreen").performClick();assertEquals(View.GONE,tagged(c.get(),"offline-list").getVisibility());assertEquals(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE,c.get().getRequestedOrientation());
            c.get().onDeviceAngle(0);c.get().onDeviceAngle(10);c.get().onDeviceAngle(350);
            assertEquals("manual fullscreen must stay held while the device itself is still portrait",View.GONE,tagged(c.get(),"offline-list").getVisibility());
            assertEquals(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE,c.get().getRequestedOrientation());
            c.get().onBackPressed();assertEquals(View.VISIBLE,tagged(c.get(),"offline-list").getVisibility());
            c.get().onDeviceAngle(90);assertEquals("exit lock must still prevent instant re-entry after manual exit",View.VISIBLE,tagged(c.get(),"offline-list").getVisibility());
            c.get().onDeviceAngle(0);c.get().onDeviceAngle(90);assertEquals("auto-enter on physical rotation to landscape must still work",View.GONE,tagged(c.get(),"offline-list").getVisibility());
        }finally{c.pause().stop().destroy();}
    }
    @Test public void timeLabelFormatsPositionAndDurationWithSeparatorHoursAndUnknownTotal()throws Exception{
        assertTimeLabel(0L,120000L,"0:00 / 2:00");
        assertTimeLabel(45000L,52000L,"0:45 / 0:52");
        assertTimeLabel(1567000L,3163000L,"26:07 / 52:43");
        assertTimeLabel(3723000L,4200000L,"1:02:03 / 1:10:00");
        assertTimeLabel(65000L,-1L,"1:05 / --:--");
        assertTimeLabel(65000L,0L,"1:05 / --:--");
    }
    private void assertTimeLabel(long position,long duration,String expected)throws Exception{
        java.lang.reflect.Method m=null;try{m=PhoneOfflinePlayerActivity.class.getDeclaredMethod("timeLabel",long.class,long.class);}catch(NoSuchMethodException e){}
        assertNotNull("timeLabel(positionMs,durationMs) must format one combined clock label",m);m.setAccessible(true);
        assertEquals(expected,m.invoke(null,position,duration));
    }
    @Test public void clockShowsCombinedTimeWithSeparatorAndFitsLongestFormatInPortraitAndLandscape()throws Exception{
        JSONObject item=done("clock-label","1",".mp4");FakeEngine fake=new FakeEngine();var c=launch(item,fake);
        try{fake.position=1567000;fake.duration=3163000;updateProgress(c.get());
            TextView clock=(TextView)tagged(c.get(),"offline-clock");assertNotNull(clock);
            assertEquals("offline-clock must show position / duration in one label, was: "+clock.getText(),"26:07 / 52:43",clock.getText().toString());
            assertClockFitsScreen(c.get(),clock,1080,1920,"portrait small window");
            fake.position=65000;fake.duration=-1;updateProgress(c.get());assertEquals("1:05 / --:--",clock.getText().toString());
            fake.position=3723000;fake.duration=4200000;updateProgress(c.get());assertEquals("1:02:03 / 1:10:00",clock.getText().toString());
            assertClockFitsScreen(c.get(),clock,1080,1920,"portrait with hour-long label");
            assertClockFitsScreen(c.get(),clock,1920,1080,"landscape fullscreen");
        }finally{c.pause().stop().destroy();}
    }
    private void updateProgress(android.app.Activity a)throws Exception{java.lang.reflect.Method m=PhoneOfflinePlayerActivity.class.getDeclaredMethod("updateProgress");m.setAccessible(true);m.invoke(a);}
    private void assertClockFitsScreen(android.app.Activity a,TextView clock,int w,int h,String where){
        View content=a.findViewById(android.R.id.content);
        content.measure(View.MeasureSpec.makeMeasureSpec(w,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(h,View.MeasureSpec.EXACTLY));content.layout(0,0,content.getMeasuredWidth(),content.getMeasuredHeight());
        assertTrue(where+": clock must have a fixed width for the longest format, was "+clock.getWidth(),clock.getWidth()>0);
        float textWidth=clock.getPaint().measureText("0:00:00 / 0:00:00");
        assertTrue(where+": clock width "+clock.getWidth()+" must fit longest format width "+textWidth+" plus padding",clock.getWidth()>=textWidth+clock.getPaddingLeft()+clock.getPaddingRight()-1);
        assertTrue(where+": clock must not wrap to a second line",clock.getLineCount()<=1);
        assertTrue(where+": clock left must be on screen, was "+clock.getLeft(),clock.getLeft()>=0);
        assertTrue(where+": clock right must be on screen with a safe right margin, right="+clock.getRight()+" screen="+w+" paddingRight="+clock.getPaddingRight(),clock.getRight()<=w&&clock.getPaddingRight()>0);
        View row=(View)clock.getParent();assertTrue(where+": clock right must stay inside its bottom row, right-off="+(clock.getRight()-clock.getLeft())+" rowW="+row.getWidth(),clock.getRight()-row.getLeft()<=row.getWidth());
    }
    private SeekBar.OnSeekBarChangeListener seekListener(SeekBar bar)throws Exception{Class<?> c=bar.getClass();while(c!=null){for(java.lang.reflect.Field f:c.getDeclaredFields())if(SeekBar.OnSeekBarChangeListener.class.isAssignableFrom(f.getType())){f.setAccessible(true);return (SeekBar.OnSeekBarChangeListener)f.get(bar);}c=c.getSuperclass();}throw new NoSuchFieldException("seek listener");}
    private ListView findList(View v){if(v instanceof ListView)return (ListView)v;if(v instanceof ViewGroup)for(int i=0;i<((ViewGroup)v).getChildCount();i++){ListView found=findList(((ViewGroup)v).getChildAt(i));if(found!=null)return found;}return null;}
}
