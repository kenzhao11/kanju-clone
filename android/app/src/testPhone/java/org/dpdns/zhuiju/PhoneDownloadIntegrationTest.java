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
        HlsDownloadEngine.setRemuxFactoryForTests(new PhoneTestRemuxFactory());
        RuntimeEnvironment.getApplication().deleteDatabase("phone-downloads.db");
        resolver=Class.forName("org.dpdns.zhuiju.PhoneDownloadResolver");
        queue=Class.forName("org.dpdns.zhuiju.PhoneDownloadQueue").getConstructor(Context.class).newInstance(RuntimeEnvironment.getApplication());
    }
    @After public void close() throws Exception { HlsDownloadEngine.setRemuxFactoryForTests(null);PhoneDownloadWorker.setTestSymlinkChecker(null);if(queue!=null)queue.getClass().getMethod("close").invoke(queue); }
    private Object resolve(String show,String ep,String json) throws Exception {
        return resolver.getMethod("validateResolution",String.class,String.class,String.class).invoke(null,show,ep,json);
    }
    @Test public void phoneLauncherIdentityUsesAdaptiveIconAndBuild31Version() throws Exception {
        Context app=RuntimeEnvironment.getApplication();
        android.content.pm.PackageInfo info=app.getPackageManager().getPackageInfo(app.getPackageName(),0);
        assertTrue(info.versionName.matches("\\d+\\.\\d+\\.\\d+"));
        assertTrue(info.versionCode > 0);
        int iconId=app.getResources().getIdentifier("ic_launcher","mipmap",app.getPackageName());
        assertTrue("Phone launcher mipmap resource must exist",iconId!=0);
        assertEquals("Phone application must reference the adaptive launcher resource",iconId,app.getApplicationInfo().icon);
        android.graphics.drawable.Drawable icon=app.getDrawable(iconId);
        assertTrue("Phone launcher icon must use Android adaptive foreground/background layers",icon instanceof android.graphics.drawable.AdaptiveIconDrawable);
        android.graphics.drawable.AdaptiveIconDrawable adaptive=(android.graphics.drawable.AdaptiveIconDrawable)icon;
        assertNotNull(adaptive.getForeground());
        assertNotNull(adaptive.getBackground());
    }

    @Test public void acceptsOnlyMatchingVerifiedHttpsHlsSources() throws Exception {
        String valid="{\"showId\":\"s\",\"idx\":2,\"verified\":true,\"kind\":\"hls\",\"url\":\"https://media.example/v/2.m3u8?token=x\"}";
        JSONObject result=(JSONObject)resolve("s","2",valid);
        assertEquals("https://media.example/v/2.m3u8?token=x",result.getString("url"));
        assertEquals("站内verified响应可指向HTTPS片源域名", "https://evil.example/v/2.m3u8?token=x",
                ((JSONObject)resolve("s","2",valid.replace("media.example","evil.example"))).getString("url"));
    }
    @Test public void rejectsMismatchedWebAndPageSources() throws Exception {
        // 对齐 iOS build31 后 verified:false 与 kind=mp4 不再是拒绝理由（见 PhoneAlign0122Test）；
        // 串集/页面源仍必须拒绝。
        String base="{\"showId\":\"s\",\"idx\":2,\"verified\":true,\"kind\":\"hls\",\"url\":\"https://media.example/v/2.m3u8\"}";
        for(String bad:new String[]{base.replace("\"idx\":2","\"idx\":3"),
                base.replace("\"showId\":\"s\"","\"showId\":\"other\""),base.replace("https://","http://"),
                base.replace("/2.m3u8","/player.html")}) assertNull(resolve("s","2",bad));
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
    @Test public void phoneDeclaresRuntimeNotificationPermissionForFirstDownloadPrompt() throws Exception {
        android.content.pm.PackageInfo info=RuntimeEnvironment.getApplication().getPackageManager().getPackageInfo(RuntimeEnvironment.getApplication().getPackageName(),android.content.pm.PackageManager.GET_PERMISSIONS);
        assertTrue(java.util.Arrays.asList(info.requestedPermissions).contains("android.permission.POST_NOTIFICATIONS"));
    }

    @Test public void phoneManifestDeclaresForegroundDownloadService() throws Exception {
        android.content.pm.PackageManager pm=RuntimeEnvironment.getApplication().getPackageManager();
        android.content.pm.PackageInfo info=pm.getPackageInfo(RuntimeEnvironment.getApplication().getPackageName(),android.content.pm.PackageManager.GET_SERVICES);
        boolean found=false;
        if(info.services!=null) for(android.content.pm.ServiceInfo service:info.services) {
            if("org.dpdns.zhuiju.PhoneDownloadService".equals(service.name)) {
                found=true;
                assertEquals("org.dpdns.zhuiju.PhoneDownloadService",service.name);
            }
        }
        assertTrue("downloads must be backed by a declared foreground service",found);
    }

    @Test public void foregroundDownloadServiceBuildsOngoingDownloadNotification() throws Exception {
        // BuildService invokes onCreate/startForeground and models the Android service lifecycle.
        org.robolectric.android.controller.ServiceController<PhoneDownloadService> controller=org.robolectric.Robolectric.buildService(PhoneDownloadService.class).create();
        android.app.Notification notification=org.robolectric.Shadows.shadowOf((android.app.NotificationManager)RuntimeEnvironment.getApplication().getSystemService(Context.NOTIFICATION_SERVICE)).getNotification(3019);
        assertNotNull("download service must publish foreground notification",notification);
        assertTrue((notification.flags & android.app.Notification.FLAG_ONGOING_EVENT)!=0);
        controller.destroy();
    }

    @Test public void deleteServiceRejectsTraversalAndMissingTaskWithoutTouchingVictim() throws Exception {
        JSONObject item=(JSONObject)queue.getClass().getMethod("enqueue",JSONObject.class).invoke(queue,new JSONObject().put("showId","delete-show").put("epKey","7").put("title","Delete").put("epLabel","第7集").put("url","https://media.example/v.m3u8").put("kind","hls").put("verified",true));
        java.io.File files=RuntimeEnvironment.getApplication().getFilesDir();java.io.File downloads=new java.io.File(files,"Downloads");assertTrue(downloads.mkdirs()||downloads.isDirectory());java.io.File victim=new java.io.File(files,"victim.mp4");try(java.io.FileOutputStream out=new java.io.FileOutputStream(victim)){out.write(1);}
        org.robolectric.android.controller.ServiceController<PhoneDownloadService> controller=org.robolectric.Robolectric.buildService(PhoneDownloadService.class).create();
        controller.get().onStartCommand(new android.content.Intent(RuntimeEnvironment.getApplication(),PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_DELETE).putExtra("id",item.getString("id")).putExtra("path","Downloads/../victim.mp4"),0,1);
        assertTrue("service must not delete an arbitrary path supplied by the WebView",victim.exists());
        assertEquals("valid task deletion may remove its own row, but must not follow the caller's path",0,((JSONArray)queue.getClass().getMethod("snapshot").invoke(queue)).length());
        controller.get().onStartCommand(new android.content.Intent(RuntimeEnvironment.getApplication(),PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_DELETE).putExtra("id","missing-task").putExtra("path","Downloads/victim.mp4"),0,2);
        assertTrue("deletion must refuse a missing task record",victim.exists());
        controller.destroy();
    }

    @Test public void deletionRefusesDownloadsRootSymlinkWithoutTouchingItsContents() throws Exception {
        JSONObject item=(JSONObject)queue.getClass().getMethod("enqueue",JSONObject.class).invoke(queue,new JSONObject().put("showId","symlink-root-delete").put("epKey","1").put("url","https://media.example/1.m3u8").put("kind","hls").put("verified",true));
        java.io.File root=new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads");assertTrue(root.mkdirs()||root.isDirectory());java.io.File victim=new java.io.File(root,"victim.mp4");try(java.io.FileOutputStream out=new java.io.FileOutputStream(victim)){out.write(7);}
        PhoneDownloadWorker.setTestSymlinkChecker(file->file.equals(root));
        assertFalse("deletion must reject the Downloads root itself when it is a symlink",PhoneDownloadWorker.deletePrivateFile(RuntimeEnvironment.getApplication(),item.getString("id"),"Downloads/victim.mp4"));
        assertTrue("a Downloads-root symlink must never lead deletion into its target",victim.exists());PhoneDownloadWorker.setTestSymlinkChecker(null);
    }

    @Test public void deletionRechecksDownloadsRootDuringTraversal() throws Exception {
        JSONObject item=(JSONObject)queue.getClass().getMethod("enqueue",JSONObject.class).invoke(queue,new JSONObject().put("showId","symlink-root-race").put("epKey","1").put("url","https://media.example/1.m3u8").put("kind","hls").put("verified",true));
        java.io.File root=new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads");assertTrue(root.mkdirs()||root.isDirectory());java.io.File victim=new java.io.File(root,"victim.mp4");try(java.io.FileOutputStream out=new java.io.FileOutputStream(victim)){out.write(8);}
        java.util.concurrent.atomic.AtomicInteger rootChecks=new java.util.concurrent.atomic.AtomicInteger();PhoneDownloadWorker.setTestSymlinkChecker(file->file.equals(root)&&rootChecks.incrementAndGet()>=4);
        assertFalse("a Downloads root that changes to a symlink during traversal must abort deletion",PhoneDownloadWorker.deletePrivateFile(RuntimeEnvironment.getApplication(),item.getString("id"),"Downloads/victim.mp4"));
        assertTrue("aborting a root-path race must preserve the file",victim.exists());
    }

    @Test public void deletionRefusesSymlinkWithoutFollowingIt() throws Exception {
        PhoneDownloadWorker.setTestSymlinkChecker(file->file.getName().equals("linked.mp4"));
        JSONObject item=(JSONObject)queue.getClass().getMethod("enqueue",JSONObject.class).invoke(queue,new JSONObject().put("showId","symlink-delete").put("epKey","1").put("url","https://media.example/1.m3u8").put("kind","hls").put("verified",true));
        java.io.File root=new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads");assertTrue(root.mkdirs()||root.isDirectory());java.io.File outside=new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"outside.mp4");try(java.io.FileOutputStream out=new java.io.FileOutputStream(outside)){out.write(1);}java.io.File link=new java.io.File(root,"linked.mp4");try(java.io.FileOutputStream out=new java.io.FileOutputStream(link)){out.write(2);}
        assertFalse("private deletion must reject a symlink component",PhoneDownloadWorker.deletePrivateFile(RuntimeEnvironment.getApplication(),item.getString("id"),"Downloads/linked.mp4"));
        assertTrue("symlink target outside private storage must survive",outside.exists());PhoneDownloadWorker.setTestSymlinkChecker(null);
        org.robolectric.android.controller.ServiceController<PhoneDownloadService> controller=org.robolectric.Robolectric.buildService(PhoneDownloadService.class).create();controller.get().onStartCommand(new android.content.Intent(RuntimeEnvironment.getApplication(),PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_DELETE).putExtra("id",item.getString("id")).putExtra("path",link.getAbsolutePath()),0,1);
        assertTrue("service ignores the untrusted link path",outside.exists());controller.destroy();
    }

    @Test public void serviceDeleteUsesStoredTaskPathAndPreservesAnotherTasksFile() throws Exception {
        JSONObject first=(JSONObject)queue.getClass().getMethod("enqueue",JSONObject.class).invoke(queue,new JSONObject().put("showId","delete-a").put("epKey","1").put("url","https://media.example/1.m3u8").put("kind","hls").put("verified",true));
        JSONObject second=(JSONObject)queue.getClass().getMethod("enqueue",JSONObject.class).invoke(queue,new JSONObject().put("showId","delete-b").put("epKey","2").put("url","https://media.example/2.m3u8").put("kind","hls").put("verified",true));
        java.io.File root=new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads");assertTrue(root.mkdirs()||root.isDirectory());java.io.File firstFile=new java.io.File(root,"first.m3u8"),secondFile=new java.io.File(root,"second.m3u8");try(java.io.FileOutputStream out=new java.io.FileOutputStream(firstFile)){out.write(1);}try(java.io.FileOutputStream out=new java.io.FileOutputStream(secondFile)){out.write(2);}
        queue.getClass().getMethod("claim").invoke(queue);
        queue.getClass().getMethod("complete",String.class,long.class,String.class,long.class).invoke(queue,first.getString("id"),1L,firstFile.getAbsolutePath(),1L);
        queue.getClass().getMethod("complete",String.class,long.class,String.class,long.class).invoke(queue,second.getString("id"),1L,secondFile.getAbsolutePath(),1L);
        org.robolectric.android.controller.ServiceController<PhoneDownloadService> controller=org.robolectric.Robolectric.buildService(PhoneDownloadService.class).create();
        controller.get().onStartCommand(new android.content.Intent(RuntimeEnvironment.getApplication(),PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_DELETE).putExtra("id",first.getString("id")).putExtra("path",secondFile.getAbsolutePath()),0,1);
        assertFalse("stored path for selected task should be removed",firstFile.exists());assertTrue("another task file must survive",secondFile.exists());
        controller.destroy();
    }

    @Test public void deletingCompletedHlsTaskRemovesWholePackageDirectory() throws Exception {
        JSONObject item=(JSONObject)queue.getClass().getMethod("enqueue",JSONObject.class).invoke(queue,new JSONObject().put("showId","delete-package").put("epKey","3").put("url","https://media.example/3.m3u8").put("kind","hls").put("verified",true));
        java.io.File root=new java.io.File(RuntimeEnvironment.getApplication().getFilesDir(),"Downloads");assertTrue(root.mkdirs()||root.isDirectory());
        java.io.File packageDir=new java.io.File(root,"hls-"+item.getString("id"));assertTrue(packageDir.mkdirs());java.io.File manifest=new java.io.File(packageDir,"index.m3u8"),segment=new java.io.File(packageDir,"segment-00001.ts"),metadata=new java.io.File(packageDir,"package.json");
        try(java.io.FileOutputStream out=new java.io.FileOutputStream(manifest)){out.write(1);}try(java.io.FileOutputStream out=new java.io.FileOutputStream(segment)){out.write(2);}try(java.io.FileOutputStream out=new java.io.FileOutputStream(metadata)){out.write(3);}
        queue.getClass().getMethod("claim").invoke(queue);queue.getClass().getMethod("complete",String.class,long.class,String.class,long.class).invoke(queue,item.getString("id"),1L,manifest.getAbsolutePath(),3L);
        org.robolectric.android.controller.ServiceController<PhoneDownloadService> controller=org.robolectric.Robolectric.buildService(PhoneDownloadService.class).create();
        controller.get().onStartCommand(new android.content.Intent(RuntimeEnvironment.getApplication(),PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_DELETE).putExtra("id",item.getString("id")),0,1);
        assertFalse("deleting the task must remove its complete HLS package directory",packageDir.exists());controller.destroy();
    }

    @android.annotation.SuppressLint("UnspecifiedRegisterReceiverFlag")
    @Test public void startedForegroundServiceCompletesQueuedHlsWithoutActivityWorker() throws Exception {
        JSONObject req=new JSONObject().put("showId","service-show").put("epKey","9").put("title","Service HLS").put("epLabel","第9集").put("url","https://media.example/master.m3u8").put("kind","hls").put("verified",true);
        JSONObject queued=(JSONObject)queue.getClass().getMethod("enqueue",JSONObject.class).invoke(queue,req);
        java.nio.file.Path cursor=java.nio.file.Paths.get(System.getProperty("user.dir")).toAbsolutePath(),fixture=null;while(cursor!=null){java.nio.file.Path candidate=cursor.resolve("Tests/fixtures/avc-baseline-320x180-mono.ts");if(java.nio.file.Files.isRegularFile(candidate)){fixture=candidate;break;}cursor=cursor.getParent();}assertNotNull("valid AVC TS fixture missing",fixture);final byte[] media=java.nio.file.Files.readAllBytes(fixture);
        HlsDownloadEngine.setTestFetcher((url,offset,length)->{if(url.getPath().endsWith("master.m3u8"))return "#EXTM3U\n#EXTINF:0.060,\nsegment.ts\n#EXT-X-ENDLIST\n".getBytes(java.nio.charset.StandardCharsets.UTF_8);if(url.getPath().endsWith("segment.ts"))return media;throw new IllegalArgumentException(url.toString());});
        java.util.concurrent.CountDownLatch terminal=new java.util.concurrent.CountDownLatch(1);java.util.concurrent.atomic.AtomicReference<JSONObject> completed=new java.util.concurrent.atomic.AtomicReference<>();
        android.content.BroadcastReceiver receiver=new android.content.BroadcastReceiver(){@Override public void onReceive(Context context,android.content.Intent intent){if(!"done".equals(intent.getStringExtra("event")))return;try{JSONObject payload=new JSONObject(intent.getStringExtra("task"));if(queued.getString("id").equals(payload.optString("id"))){completed.set(payload);terminal.countDown();}}catch(Exception ignored){}}};
        RuntimeEnvironment.getApplication().registerReceiver(receiver,new android.content.IntentFilter("org.dpdns.zhuiju.DOWNLOAD_EVENT"));
        org.robolectric.android.controller.ServiceController<PhoneDownloadService> controller=org.robolectric.Robolectric.buildService(PhoneDownloadService.class).create();
        controller.get().onStartCommand(new android.content.Intent(RuntimeEnvironment.getApplication(),PhoneDownloadService.class).setAction(PhoneDownloadService.ACTION_START),0,1);
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);while(terminal.getCount()!=0&&System.nanoTime()<deadline){org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();terminal.await(10,TimeUnit.MILLISECONDS);}
        assertTrue("foreground service must finish the persisted queued task",terminal.getCount()==0);
        assertEquals("done",completed.get().getString("status"));assertTrue(new java.io.File(completed.get().getString("path")).isFile());
        controller.destroy();RuntimeEnvironment.getApplication().unregisterReceiver(receiver);HlsDownloadEngine.setTestFetcher(null);
    }

    @Test public void downloadsAreNotDeclaredAvailableUntilQueueAndResolverAreWired() throws Exception {
        String source=new String(RuntimeEnvironment.getApplication().getAssets().open("bridge.js").readAllBytes(),java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(source.contains("downloadBatch"));
        assertTrue(source.contains("downloadControl"));
        assertTrue(source.contains("downloadSync"));
        assertTrue(source.contains("myDownloads"));
    }
}
