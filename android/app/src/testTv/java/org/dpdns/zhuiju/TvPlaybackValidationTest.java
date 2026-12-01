package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class TvPlaybackValidationTest {
    private JSONObject episode() throws Exception { return new JSONObject().put("idx", 18).put("label", "第19集"); }
    private JSONObject valid() throws Exception {
        return new JSONObject().put("showId", "show-a").put("idx", 18).put("episodeNumber", 19)
                .put("verified", true).put("url", "https://video.example/opaque?token=test").put("kind", "hls");
    }
    private void rejected(JSONObject value, JSONObject episode) throws Exception {
        try { TvPlaybackValidation.validate(value, "show-a", episode); fail("Unsafe source accepted"); }
        catch (Exception expected) { assertNotNull(expected.getMessage()); }
    }
    @Test public void acceptsVerifiedEpisode19AndOpaqueHlsAddress() throws Exception { TvPlaybackValidation.validate(valid(), "show-a", episode()); }
    @Test public void rejectsWrongShow() throws Exception { rejected(valid().put("showId", "other"), episode()); }
    @Test public void rejectsWrongIndex() throws Exception { rejected(valid().put("idx", 1), episode()); }
    @Test public void rejectsWrongEpisodeNumber() throws Exception { rejected(valid().put("episodeNumber", 2), episode()); }
    @Test public void rejectsMissingEpisodeNumber() throws Exception { JSONObject value = valid(); value.remove("episodeNumber"); rejected(value, episode()); }
    @Test public void rejectsUnverifiedSource() throws Exception { rejected(valid().put("verified", false), episode()); }
    @Test public void rejectsPlainHttpAndMalformedUrls() throws Exception {
        for (String url : new String[] {"http://video.example/a.mp4", "https:///missing-host", "https://user:secret@video.example/a.mp4", "file:///sdcard/test"}) rejected(valid().put("url", url), episode());
    }
    @Test public void rejectsWebPagesAndUnknownFormats() throws Exception { rejected(valid().put("kind", "html"), episode()); }
    @Test public void varietyLabelsNeedNotMatchIndexPlusOne() throws Exception {
        TvPlaybackValidation.validate(valid().put("episodeNumber", 300), "show-a", episode().put("label", "2026-11-13 加更版"));
    }
    @Test public void hugeEpisodeLabelsDoNotCrashIntegerParser() throws Exception { rejected(valid(), episode().put("label", "第9999999999999999999集")); }
}
