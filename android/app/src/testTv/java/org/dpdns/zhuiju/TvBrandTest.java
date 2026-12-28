package org.dpdns.zhuiju;

import static org.junit.Assert.assertEquals;

import android.content.Context;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/** code43 桌面名返修：TV 应用名改为「阿噗影视 TV」，包名与签名不动。 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = {28, 35})
public class TvBrandTest {
    @Test public void applicationLabelUsesApuBranding() {
        Context app = RuntimeEnvironment.getApplication();
        assertEquals("阿噗影视 TV", app.getApplicationInfo().loadLabel(app.getPackageManager()).toString());
    }
}
