package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import org.junit.Test;

public class PlaybackSpeedsTest {
    @Test public void matchesWebsiteChoices() {
        assertArrayEquals(new float[] {1f, 1.5f, 2f, 2.5f, 3f}, PlaybackSpeeds.values(), 0f);
        assertEquals(5, PlaybackSpeeds.labels().length);
        for (int index = 0; index < 5; index++) assertEquals(index, PlaybackSpeeds.indexOf(PlaybackSpeeds.values()[index]));
    }

    @Test public void invalidSavedSpeedsReturnToOne() {
        for (float invalid : new float[] {0f, -1f, 0.5f, 1.25f, 4f, Float.NaN, Float.POSITIVE_INFINITY}) {
            assertEquals(1f, PlaybackSpeeds.normalize(invalid), 0f);
        }
    }
}
