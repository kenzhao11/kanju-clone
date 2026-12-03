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
        PhoneDownloadCoverCache.setFetcherForTests((url)->new PhoneDownloadCoverCache.Response(200,"image/png",java.util.Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p7sAAAAASUVORK5CYII=")));
        String cached=PhoneDownloadCoverCache.cache(context,"show-42","https://covers.example/poster.png",true);
        assertNotNull("a validated poster should be cached",cached);
        assertFalse("database/path state should remain relative",new File(cached).isAbsolute());
        File file=new File(context.getFilesDir(),"DownloadCovers/"+cached);assertTrue(file.isFile());assertTrue(file.length()>0);
    }
}
