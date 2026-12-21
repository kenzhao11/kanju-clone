package org.dpdns.zhuiju

import androidx.compose.ui.focus.FocusRequester
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class TvFocusCoordinatorTest {
    @Test fun coordinatorOwnsStableCardAndLineRequesters() {
        val focus = FocusCoordinator()
        val hero = FocusRequester()
        focus.registerHeroRequester("home-hero-watch", hero)
        assertSame(hero, focus.requesterFor("home-hero-watch"))
        assertSame(focus.requesterFor("poster-home-recent-s1"), focus.requesterFor("poster-home-recent-s1"))
        assertSame(focus.lineRequesterFor("默认"), focus.lineRequesterFor("默认"))
        assertEquals(false, focus.requesterFor("poster-home-recent-s1") === focus.requesterFor("poster-home-recent-s2"))
    }
}
