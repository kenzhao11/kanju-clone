package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.*;
import android.net.Uri;
import java.io.File;
import java.nio.file.Files;
import java.lang.reflect.Method;
import org.json.JSONObject;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.*;
import org.robolectric.annotation.Config;
import org.robolectric.android.controller.ActivityController;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28)
public class PhoneDownloadShareIntentTest {
    private Context context;private PhoneDownloadQueue queue;private ActivityController<PhoneDownloadLibraryActivity> activity;
    @Before public void setup()throws Exception{java.lang.reflect.Field cache=androidx.core.content.FileProvider.class.getDeclaredField("sCache");cache.setAccessible(true);((java.util.Map<?,?>)cache.get(null)).clear();Shadows.shadowOf(android.webkit.MimeTypeMap.getSingleton()).addExtensionMimeTypeMapping("mp4","video/mp4");context=RuntimeEnvironment.getApplication();context.deleteDatabase("phone-downloads.db");queue=new PhoneDownloadQueue(context,false);activity=Robolectric.buildActivity(PhoneDownloadLibraryActivity.class).setup();}
    @After public void close(){activity.pause().stop().destroy();queue.close();}
    private JSONObject item(String path,String status)throws Exception{return new JSONObject().put("path",path).put("status",status);}
    private void share(JSONObject item)throws Exception{Method method=PhoneDownloadLibraryActivity.class.getDeclaredMethod("share",JSONObject.class);method.setAccessible(true);method.invoke(activity.get(),item);}
    @Test public void shareUsesReadOnlyTemporaryContentGrantAndMatchingClipData()throws Exception{
        File directory=new File(context.getFilesDir(),"Downloads");assertTrue(directory.mkdirs()||directory.isDirectory());File file=new File(directory,"owned.mp4");Files.write(file.toPath(),new byte[]{1});
        JSONObject task=queue.enqueue(new JSONObject().put("showId","share").put("epKey","1").put("url","https://media.example/1.mp4").put("kind","mp4").put("verified",true));queue.claim();assertTrue(queue.complete(task.getString("id"),1,file.getAbsolutePath(),1));
        Uri expectedUri=androidx.core.content.FileProvider.getUriForFile(context,context.getPackageName()+".downloads",file);
        assertEquals("video/mp4",context.getContentResolver().getType(expectedUri));
        share(item(file.getAbsolutePath(),"done"));Intent chooser=Shadows.shadowOf(activity.get()).getNextStartedActivity();assertNotNull("sharing an owned completed video must launch a chooser",chooser);assertEquals(Intent.ACTION_CHOOSER,chooser.getAction());Intent send=chooser.getParcelableExtra(Intent.EXTRA_INTENT);assertNotNull(send);
        assertEquals(Intent.ACTION_SEND,send.getAction());assertEquals("video/mp4",send.getType());assertEquals("only a temporary read grant is allowed",Intent.FLAG_GRANT_READ_URI_PERMISSION,send.getFlags());
        Uri uri=send.getParcelableExtra(Intent.EXTRA_STREAM);assertNotNull(uri);assertEquals("content",uri.getScheme());assertEquals(context.getPackageName()+".downloads",uri.getAuthority());assertFalse(uri.toString().contains(context.getFilesDir().getAbsolutePath()));
        assertNotNull("explicit ClipData must accompany the stream for recipient grants",send.getClipData());assertEquals(1,send.getClipData().getItemCount());assertEquals(uri,send.getClipData().getItemAt(0).getUri());assertNotNull("the chooser must forward ClipData with its temporary read grant",chooser.getClipData());assertEquals(uri,chooser.getClipData().getItemAt(0).getUri());assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION,chooser.getFlags());
        try(android.os.ParcelFileDescriptor descriptor=context.getContentResolver().openFileDescriptor(uri,"r")){assertNotNull(descriptor);}
        for(String mode:new String[]{"w","rw","rwt"}){try{context.getContentResolver().openFileDescriptor(uri,mode);fail("write mode must be rejected: "+mode);}catch(java.io.FileNotFoundException expected){}}
        queue.delete(task.getString("id"));try{context.getContentResolver().openFileDescriptor(uri,"r");fail("a deleted queue reference must revoke provider ownership");}catch(java.io.FileNotFoundException expected){}
    }
    @Test public void shareRejectsPrivateFilesOutsideDownloadsAndIncompleteOrHlsPaths()throws Exception{
        File outside=new File(context.getFilesDir(),"private.mp4");Files.write(outside.toPath(),new byte[]{1});File downloads=new File(context.getFilesDir(),"Downloads");assertTrue(downloads.mkdirs()||downloads.isDirectory());File incomplete=new File(downloads,"incomplete.mp4"),manifest=new File(downloads,"index.m3u8");Files.write(incomplete.toPath(),new byte[]{1});Files.write(manifest.toPath(),new byte[]{1});
        for(JSONObject invalid:new JSONObject[]{item(outside.getAbsolutePath(),"done"),item(incomplete.getAbsolutePath(),"running"),item(manifest.getAbsolutePath(),"done")}){share(invalid);assertNull("rejected data must not start a recipient",Shadows.shadowOf(activity.get()).getNextStartedActivity());}
        try{androidx.core.content.FileProvider.getUriForFile(context,context.getPackageName()+".downloads",outside);fail("the provider may expose only Downloads");}catch(IllegalArgumentException expected){}
    }
}
