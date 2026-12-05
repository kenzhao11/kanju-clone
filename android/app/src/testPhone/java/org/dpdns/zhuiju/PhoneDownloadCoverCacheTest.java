package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.Context;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import java.io.File;

@RunWith(RobolectricTestRunner.class)
public class PhoneDownloadCoverCacheTest {
    @org.junit.Before public void seedExistingCoverReferences() throws Exception {
        Context context=org.robolectric.RuntimeEnvironment.getApplication();
        context.deleteDatabase("phone-downloads.db");
        PhoneDownloadQueue queue=new PhoneDownloadQueue(context,false);
        try { for(String show:new String[]{"show-42","cleanup-show"})queue.enqueue(new org.json.JSONObject().put("showId",show).put("epKey","1").put("url","https://media.example/1.mp4").put("kind","mp4").put("verified",true)); }
        finally {queue.close();}
    }
    @org.junit.After public void resetFetcher(){PhoneDownloadCoverCache.setFetcherForTests(null);}
    @Test public void savesValidatedHttpsImageAsPrivateRelativeCover() throws Exception {
        Context context=org.robolectric.RuntimeEnvironment.getApplication();
        PhoneDownloadCoverCache.setFetcherForTests((url)->new PhoneDownloadCoverCache.Response(200,"image/png",png()));
        String cached=PhoneDownloadCoverCache.cache(context,"show-42","https://covers.example/poster.png",true);
        assertNotNull("a validated poster should be cached",cached);
        assertFalse("database/path state should remain relative",new File(cached).isAbsolute());
        File file=new File(context.getFilesDir(),"DownloadCovers/"+cached);assertTrue(file.isFile());assertTrue(file.length()>0);
    }
    @Test public void coverCacheRejectsNonHttpsAndUnreferencedRowsBeforeNetwork() throws Exception {
        Context context=org.robolectric.RuntimeEnvironment.getApplication();java.util.concurrent.atomic.AtomicInteger calls=new java.util.concurrent.atomic.AtomicInteger();PhoneDownloadCoverCache.setFetcherForTests(url->{calls.incrementAndGet();return new PhoneDownloadCoverCache.Response(200,"image/png",png());});
        assertNull(PhoneDownloadCoverCache.cache(context,"bad-scheme","http://covers.example/a.png",true));assertNull(PhoneDownloadCoverCache.cache(context,"unreferenced","https://covers.example/a.png",false));assertEquals(0,calls.get());
    }
    @Test public void removesPosterOnlyAfterLastEpisodeForShowIsDeleted() throws Exception {
        Context context=org.robolectric.RuntimeEnvironment.getApplication();
        PhoneDownloadCoverCache.setFetcherForTests((url)->new PhoneDownloadCoverCache.Response(200,"image/png",png()));
        String relative=PhoneDownloadCoverCache.cache(context,"cleanup-show","https://covers.example/poster.png",true);assertNotNull(relative);
        org.json.JSONArray remaining=new org.json.JSONArray().put(new org.json.JSONObject().put("showId","cleanup-show"));
        PhoneDownloadCoverCache.cleanupIfUnused(context,"cleanup-show",remaining);assertNotNull(PhoneDownloadCoverCache.file(context,relative));
        PhoneDownloadCoverCache.cleanupIfUnused(context,"cleanup-show",new org.json.JSONArray());assertNull("last-episode deletion must remove the orphan poster",PhoneDownloadCoverCache.file(context,relative));
    }
    @Test public void doesNotCommitCoverWhenLastEpisodeDisappearsDuringFetch() throws Exception {
        Context context=org.robolectric.RuntimeEnvironment.getApplication();
        PhoneDownloadQueue queue=new PhoneDownloadQueue(context,false);
        org.json.JSONObject row=queue.enqueue(new org.json.JSONObject().put("showId","racing-show").put("epKey","1").put("url","https://media.example/1.mp4").put("kind","mp4").put("verified",true));
        try {
            PhoneDownloadCoverCache.setFetcherForTests(url->{
                assertTrue(queue.delete(row.getString("id")));
                PhoneDownloadCoverCache.cleanupIfUnused(context,"racing-show",queue.snapshot());
                return new PhoneDownloadCoverCache.Response(200,"image/png",png());
            });
            String relative=PhoneDownloadCoverCache.cache(context,"racing-show","https://covers.example/poster.png",true);
            assertNull("a cover whose last queue reference disappeared while fetching must not be committed",relative);
            File root=new File(context.getFilesDir(),"DownloadCovers");
            assertTrue("no committed cover or temporary file may survive",root.list()==null||root.list().length==0);
        } finally { PhoneDownloadCoverCache.setFetcherForTests(null);queue.close(); }
    }
    private static byte[] png()throws Exception{android.graphics.Bitmap bitmap=android.graphics.Bitmap.createBitmap(1,1,android.graphics.Bitmap.Config.ARGB_8888);java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream();bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,out);bitmap.recycle();return out.toByteArray();}
}
