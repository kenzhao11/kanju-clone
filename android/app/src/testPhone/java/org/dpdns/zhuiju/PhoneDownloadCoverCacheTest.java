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
    private static byte[] png()throws Exception{android.graphics.Bitmap bitmap=android.graphics.Bitmap.createBitmap(1,1,android.graphics.Bitmap.Config.ARGB_8888);java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream();bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,out);bitmap.recycle();return out.toByteArray();}
}
