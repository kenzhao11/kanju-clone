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

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28)
public class PhoneOfflinePlayerTest {
    private Context context;
    private PhoneDownloadQueue queue;
    @Before public void setup(){context=RuntimeEnvironment.getApplication();context.deleteDatabase("phone-downloads.db");queue=new PhoneDownloadQueue(context,false);}
    @After public void close(){queue.close();}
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
    private ListView findList(View v){if(v instanceof ListView)return (ListView)v;if(v instanceof ViewGroup)for(int i=0;i<((ViewGroup)v).getChildCount();i++){ListView found=findList(((ViewGroup)v).getChildAt(i));if(found!=null)return found;}return null;}
}
