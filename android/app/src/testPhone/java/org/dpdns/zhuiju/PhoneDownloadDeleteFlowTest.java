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
    private void delete(String id,String showId,String epKey,int startId)throws Exception{service.get().onStartCommand(new Intent(context,PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_DELETE).putExtra("id",id).putExtra("showId",showId).putExtra("epKey",epKey),0,startId);Shadows.shadowOf(Looper.getMainLooper()).idle();}
    private JSONObject lastDeleteResult()throws Exception{JSONObject found=null;for(Intent broadcast:Shadows.shadowOf(RuntimeEnvironment.getApplication()).getBroadcastIntents())if("deleteResult".equals(broadcast.getStringExtra("event")))found=new JSONObject(broadcast.getStringExtra("task"));return found;}

    /* 网页片库里的旧记录没有原生任务 id：空 id 时安卓按 showId+epKey 找到那一行，删文件、删记录并回 deleteResult。 */
    @Test public void emptyIdDeleteFindsRowByShowAndEpisodeAndReportsResult()throws Exception{
        JSONObject item=completed("legacy-show","3");launch();delete("","legacy-show","3",1);
        assertEquals(0,queue.snapshot().length());assertFalse(new File(item.getString("path")).exists());
        JSONObject result=lastDeleteResult();assertNotNull("空 id 也要回 deleteResult",result);
        assertTrue(result.getBoolean("ok"));assertEquals(item.getString("id"),result.getString("id"));
        assertEquals("legacy-show",result.getString("showId"));assertEquals("3",result.getString("epKey"));
    }

    /* id、showId、epKey 三个都为空才拒绝；只要有一个能定位就不拒。 */
    @Test public void deleteWithoutIdShowOrEpisodeIsRejected()throws Exception{
        java.lang.reflect.Method reason=PhoneActivity.class.getDeclaredMethod("bridgeRejectionReason",String.class,boolean.class,JSONObject.class);reason.setAccessible(true);
        assertEquals("invalid-download-delete",reason.invoke(null,"https://zhuiju.dpdns.org",true,new JSONObject().put("action","deleteDownload")));
        assertEquals("invalid-download-delete",reason.invoke(null,"https://zhuiju.dpdns.org",true,new JSONObject().put("action","deleteDownload").put("id","").put("showId","").put("epKey","")));
        assertNull(reason.invoke(null,"https://zhuiju.dpdns.org",true,new JSONObject().put("action","deleteDownload").put("showId","s").put("epKey","1")));
        JSONObject item=completed("empty-show","2");
        PhoneDownloadWorker worker=new PhoneDownloadWorker(context,queue,(event,task)->{});
        assertFalse(worker.delete("","","",""));
        assertFalse(worker.delete("","","empty-show",""));
        assertTrue("拒绝时文件不能被删",new File(item.getString("path")).exists());
        assertTrue(worker.delete("","","empty-show","2"));
        assertFalse(new File(item.getString("path")).exists());
        worker.close();
    }

    /* 删除回执要原样带回网页发来的删除代次，网页才能认出迟到的成功只对应哪一次删除。 */
    @Test public void deleteResultEchoesDeleteGeneration()throws Exception{
        JSONObject item=completed("gen-show","4");launch();
        service.get().onStartCommand(new Intent(context,PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_DELETE).putExtra("id","").putExtra("showId","gen-show").putExtra("epKey","4").putExtra("deleteGen","17"),0,1);
        Shadows.shadowOf(Looper.getMainLooper()).idle();
        assertEquals(0,queue.snapshot().length());assertFalse(new File(item.getString("path")).exists());
        JSONObject result=lastDeleteResult();assertNotNull(result);assertTrue(result.getBoolean("ok"));
        assertEquals("17",result.getString("deleteGen"));
        assertEquals(item.getString("id"),result.getString("id"));
        /* 原生片库直接删（没有网页代次）：原生生成 native- 前缀 token，网页据此只清片库行。 */
        JSONObject other=completed("gen-show","5");
        service.get().onStartCommand(new Intent(context,PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_DELETE).putExtra("id",other.getString("id")).putExtra("showId","gen-show").putExtra("epKey","5"),0,2);
        Shadows.shadowOf(Looper.getMainLooper()).idle();
        assertFalse(new File(other.getString("path")).exists());
        JSONObject second=lastDeleteResult();assertNotNull(second);assertTrue(second.getBoolean("ok"));
        assertTrue("native delete must carry a native- token: "+second.getString("deleteGen"),second.getString("deleteGen").startsWith("native-"));
    }

    /* 启动对账：原生快照给 done 行标 fileMissing，网页才能把文件没了的集标成「文件丢失」。 */
    @Test public void snapshotMarksDoneRowsWhoseFileIsGone()throws Exception{
        JSONObject present=completed("snap-show","1");JSONObject gone=completed("snap-show","2");
        assertTrue(new File(gone.getString("path")).delete());
        ActivityController<PhoneActivity> host=Robolectric.buildActivity(PhoneActivity.class).create().start().resume().visible();PhoneActivity screen=host.get();
        android.webkit.WebView view=(android.webkit.WebView)fieldOf(screen,"webView");view.loadUrl("https://zhuiju.dpdns.org/");Shadows.shadowOf(Looper.getMainLooper()).idle();
        java.lang.reflect.Method send=PhoneActivity.class.getDeclaredMethod("sendDownloadSnapshot",boolean.class);send.setAccessible(true);send.invoke(screen,false);Shadows.shadowOf(Looper.getMainLooper()).idle();
        String js=Shadows.shadowOf(view).getLastEvaluatedJavascript();assertNotNull(js);
        assertTrue("done 但文件不在要标 fileMissing: "+js,js.contains("snap-show")&&js.contains("fileMissing\\\":true"));
        assertTrue("文件还在的 done 行不能被标成丢失: "+js,js.contains("fileMissing\\\":false"));
        host.destroy();
    }
    private static Object fieldOf(Object target,String name)throws Exception{java.lang.reflect.Field field=target.getClass().getDeclaredField(name);field.setAccessible(true);return field.get(target);}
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
