package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.Context;
import android.content.Intent;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ListView;
import android.widget.TextView;
import java.io.File;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.*;
import org.robolectric.annotation.Config;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.android.controller.ServiceController;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28)
public class PhoneDownloadDeleteFlowTest {
    @Test public void episodeMatchWinsOverMismatchedLegacyId() throws Exception {
        JSONObject target=completed("priority-show","1");
        JSONObject other=completed("other-show","2");
        PhoneDownloadWorker worker=new PhoneDownloadWorker(context,queue,(event,task)->{});
        assertTrue(worker.delete(other.getString("id"),"",target.getString("showId"),target.getString("epKey")));
        assertFalse(new File(target.getString("path")).exists());
        assertTrue(new File(other.getString("path")).exists());
        worker.close();
    }
    private Context context;
    private PhoneDownloadQueue queue;
    private ActivityController<PhoneDownloadLibraryActivity> activity;
    private ServiceController<PhoneDownloadService> service;
    @Before public void setup(){context=RuntimeEnvironment.getApplication();context.deleteDatabase("phone-downloads.db");queue=new PhoneDownloadQueue(context,false);}
    @After public void close(){PhoneDownloadWorker.setTestSymlinkChecker(null);PhoneDownloadCoverCache.setFetcherForTests(null);if(activity!=null)activity.pause().stop().destroy();if(service!=null)service.destroy();queue.close();}
    private JSONObject completed(String show,String ep)throws Exception{
        JSONObject item=queue.enqueue(new JSONObject().put("showId",show).put("title",show).put("epKey",ep).put("epLabel","第"+ep+"集").put("url","https://media.example/"+ep+".mp4").put("kind","mp4").put("verified",true));
        queue.claim();File root=new File(context.getFilesDir(),"Downloads");assertTrue(root.mkdirs()||root.isDirectory());File file=new File(root,item.getString("id")+".mp4");Files.write(file.toPath(),new byte[]{1,2,3});
        assertTrue(queue.complete(item.getString("id"),1,file.getAbsolutePath(),3));return new JSONObject(item.toString()).put("path",file.getAbsolutePath());
    }
    private String cacheCover(String show)throws Exception{
        PhoneDownloadCoverCache.setFetcherForTests(url->{android.graphics.Bitmap image=android.graphics.Bitmap.createBitmap(1,1,android.graphics.Bitmap.Config.ARGB_8888);java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream();image.compress(android.graphics.Bitmap.CompressFormat.PNG,100,out);image.recycle();return new PhoneDownloadCoverCache.Response(200,"image/png",out.toByteArray());});
        String cached=PhoneDownloadCoverCache.cache(context,show,"https://covers.example/a.png",true);assertNotNull(cached);return cached;
    }
    private void launch(){activity=Robolectric.buildActivity(PhoneDownloadLibraryActivity.class).setup();service=Robolectric.buildService(PhoneDownloadService.class).create();}
    private ViewGroup root(){return (ViewGroup)((ViewGroup)activity.get().findViewById(android.R.id.content)).getChildAt(0);}
    private ListView visibleList(){for(int i=0;i<root().getChildCount();i++)if(root().getChildAt(i) instanceof ListView)return (ListView)root().getChildAt(i);throw new AssertionError("visible list missing");}
    private void openShow(){ListView list=visibleList();list.performItemClick(list.getAdapter().getView(0,null,list),0,0);}
    private void delete(JSONObject item,int startId)throws Exception{service.get().onStartCommand(new Intent(context,PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_DELETE).putExtra("id",item.getString("id")).putExtra("showId",item.getString("showId")).putExtra("epKey",item.getString("epKey")),0,startId);Shadows.shadowOf(Looper.getMainLooper()).idle();}
    @android.annotation.SuppressLint("UnspecifiedRegisterReceiverFlag") // This suite explicitly runs on API 28.
    @Test public void serviceBroadcastRefreshesEpisodesAndCleansCoverOnlyAfterLastDelete()throws Exception{
        JSONObject one=completed("flow-show","1"),two=completed("flow-show","2");
        String cover=cacheCover("flow-show");
        List<Boolean> coverAtBroadcast=new ArrayList<>();android.content.BroadcastReceiver observer=new android.content.BroadcastReceiver(){@Override public void onReceive(Context c,Intent i){if("deleteResult".equals(i.getStringExtra("event")))coverAtBroadcast.add(PhoneDownloadCoverCache.file(context,cover)!=null);}};
        context.registerReceiver(observer,new android.content.IntentFilter("org.dpdns.zhuiju.DOWNLOAD_EVENT"));
        try{launch();openShow();assertEquals(2,visibleList().getAdapter().getCount());delete(one,1);
            assertEquals(1,queue.snapshot().length());assertFalse(new File(one.getString("path")).exists());assertEquals("activity must re-read SQLite after the service broadcast",1,visibleList().getAdapter().getCount());assertNotNull(PhoneDownloadCoverCache.file(context,cover));
            delete(two,2);assertEquals(0,queue.snapshot().length());assertEquals("我的下载",((TextView)root().getChildAt(0)).getText().toString());assertEquals(0,visibleList().getAdapter().getCount());assertNull(PhoneDownloadCoverCache.file(context,cover));assertEquals(java.util.Arrays.asList(true,false),coverAtBroadcast);
        }finally{context.unregisterReceiver(observer);}
    }
    @Test public void failedServiceDeleteBroadcastKeepsRowFileCoverAndDisplaysRetryMessage()throws Exception{
        JSONObject item=completed("failed-flow","1");String cover=cacheCover("failed-flow");File file=new File(item.getString("path"));PhoneDownloadWorker.setTestSymlinkChecker(f->f.equals(file));launch();openShow();delete(item,1);
        assertEquals(1,queue.snapshot().length());assertTrue(file.isFile());assertNotNull("failed deletion must preserve its cover",PhoneDownloadCoverCache.file(context,cover));assertEquals(1,visibleList().getAdapter().getCount());
        android.app.AlertDialog dialog=org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog();assertNotNull(dialog);assertTrue(org.robolectric.Shadows.shadowOf(dialog).getMessage().toString().contains("任务记录已保留"));
        Intent result=null;for(Intent broadcast:Shadows.shadowOf(RuntimeEnvironment.getApplication()).getBroadcastIntents())if("deleteResult".equals(broadcast.getStringExtra("event")))result=broadcast;assertNotNull(result);assertFalse(new JSONObject(result.getStringExtra("task")).getBoolean("ok"));
    }
    @Test public void deleteBroadcastDoesNotReopenEpisodesAfterReturningToShowList()throws Exception{
        JSONObject one=completed("returned-flow","1");completed("returned-flow","2");launch();openShow();root().getChildAt(0).performClick();assertEquals("我的下载",((TextView)root().getChildAt(0)).getText().toString());
        delete(one,1);assertEquals("a result delivered after navigating back must refresh shows without reopening episodes","我的下载",((TextView)root().getChildAt(0)).getText().toString());assertEquals(1,visibleList().getAdapter().getCount());
    }
}
