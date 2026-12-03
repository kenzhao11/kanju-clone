package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.Context;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import java.io.File;

@RunWith(RobolectricTestRunner.class)
public class PhoneDownloadCoverCacheTest {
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
    private static byte[] png()throws Exception{android.graphics.Bitmap bitmap=android.graphics.Bitmap.createBitmap(1,1,android.graphics.Bitmap.Config.ARGB_8888);java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream();bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,out);bitmap.recycle();return out.toByteArray();}
}
