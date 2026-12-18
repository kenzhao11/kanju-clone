package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class TvSearchTest {
    @Test public void mapsUpstreamKindNamesToVisibleCategories() {
        assertEquals("tv", TvSearch.categoryKeyStatic("series"));
        assertEquals("tv", TvSearch.categoryKeyStatic("short_drama"));
        assertEquals("movie", TvSearch.categoryKeyStatic("movie"));
        assertEquals("anime", TvSearch.categoryKeyStatic("animation"));
        assertEquals("variety", TvSearch.categoryKeyStatic("documentary"));
    }

    @Test public void searchMatchesChineseTitleAndItsPinyinInitials() throws Exception {
        JSONObject item = new JSONObject().put("title", "三体");
        assertTrue(TvSearch.matchesStatic(item, "三体"));
        assertTrue(TvSearch.matchesStatic(item, "st"));
        assertFalse(TvSearch.matchesStatic(item, "zz"));
    }
}
