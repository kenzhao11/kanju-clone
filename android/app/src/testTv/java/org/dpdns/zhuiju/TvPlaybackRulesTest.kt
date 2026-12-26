package org.dpdns.zhuiju

import android.view.KeyEvent
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvPlaybackRulesTest {
    @Test fun leftKeyIsNeverSwallowedOutsidePlayback() {
        val notPlayingCollapsed = tvKeyAction(KeyEvent.KEYCODE_DPAD_LEFT, playing = false, expanded = false)
        val notPlayingExpanded = tvKeyAction(KeyEvent.KEYCODE_DPAD_LEFT, playing = false, expanded = true)
        assertEquals(TvKeyAction.NONE, notPlayingCollapsed)
        assertEquals(TvKeyAction.NONE, notPlayingExpanded)
        assertEquals(TvKeyAction.NONE, tvKeyAction(KeyEvent.KEYCODE_DPAD_RIGHT, playing = false, expanded = true))
    }

    @Test fun playbackControlBarHandsLeftRightToFocusExceptOnProgressSlider() {
        assertEquals(TvKeyAction.NONE, tvKeyAction(KeyEvent.KEYCODE_DPAD_LEFT, playing = true, expanded = false, controlsVisible = true))
        assertEquals(TvKeyAction.NONE, tvKeyAction(KeyEvent.KEYCODE_DPAD_RIGHT, playing = true, expanded = false, controlsVisible = true))
        assertEquals(TvKeyAction.SEEK_BACK, tvKeyAction(KeyEvent.KEYCODE_DPAD_LEFT, playing = true, expanded = false, controlsVisible = true, progressFocused = true))
        assertEquals(TvKeyAction.SEEK_FORWARD, tvKeyAction(KeyEvent.KEYCODE_DPAD_RIGHT, playing = true, expanded = false, controlsVisible = true, progressFocused = true))
        assertEquals(TvKeyAction.SEEK_BACK, tvKeyAction(KeyEvent.KEYCODE_DPAD_LEFT, playing = true, expanded = false, controlsVisible = false))
        assertEquals(TvKeyAction.SEEK_FORWARD, tvKeyAction(KeyEvent.KEYCODE_DPAD_RIGHT, playing = true, expanded = false, controlsVisible = false))
    }

    @Test fun playbackKeysKeepSeekMenuAndPlayPauseBehavior() {
        assertEquals(TvKeyAction.SEEK_BACK, tvKeyAction(KeyEvent.KEYCODE_DPAD_LEFT, playing = true, expanded = false))
        assertEquals(TvKeyAction.SEEK_FORWARD, tvKeyAction(KeyEvent.KEYCODE_DPAD_RIGHT, playing = true, expanded = false))
        assertEquals(TvKeyAction.OPEN_PLAYBACK_MENU, tvKeyAction(KeyEvent.KEYCODE_MENU, playing = true, expanded = false))
        assertEquals(TvKeyAction.NONE, tvKeyAction(KeyEvent.KEYCODE_MENU, playing = false, expanded = false))
        assertEquals(TvKeyAction.TOGGLE_PLAY_PAUSE, tvKeyAction(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, playing = false, expanded = false))
    }

    @Test fun menuKeyOpensOnPlaybackScreenEvenWhenPlaybackStopped() {
        assertEquals(TvKeyAction.OPEN_PLAYBACK_MENU, tvKeyAction(KeyEvent.KEYCODE_MENU, playing = false, expanded = false, onPlaybackScreen = true))
        assertEquals(TvKeyAction.OPEN_PLAYBACK_MENU, tvKeyAction(KeyEvent.KEYCODE_PROG_RED, playing = false, expanded = false, onPlaybackScreen = true))
        assertEquals(TvKeyAction.NONE, tvKeyAction(KeyEvent.KEYCODE_MENU, playing = false, expanded = false))
    }

    @Test fun attemptLogAndFourKTimeoutRules() {
        assertEquals("attempt line=4K海外-官方C decode=software reason=fallback result=timeout", tvAttemptLog("4K海外-官方C", true, "fallback", "timeout"))
        assertEquals("attempt line=默认 decode=hardware reason=user result=firstFrame", tvAttemptLog("默认", false, "user", "firstFrame"))
        assertTrue(isFourKLine("4K海外-官方C"))
        assertTrue(isFourKLine("4k-test"))
        assertFalse(isFourKLine("线路A"))
        assertEquals(12_000L, firstFrameTimeoutForLine("4K海外-官方C", 5_000L))
        assertEquals(5_000L, firstFrameTimeoutForLine("线路A", 5_000L))
        assertEquals(15_000L, firstFrameTimeoutForLine("1080P-官方Z", 5_000L, userSelected = true))
        assertEquals(15_000L, firstFrameTimeoutForLine("4K海外-官方C", 5_000L, userSelected = true))
        assertEquals(5_000L, firstFrameTimeoutForLine("1080P-官方Z", 5_000L, userSelected = false))
    }

    @Test fun automaticAndManualNextEpisodeUseNumericIndexAndSurviveLineSwitch() {
        val episodes = (0..23).map { TvEpisode(it, "第${it + 1}集", "url-$it") }
        assertEquals(episodes[1], adjacentTvEpisode(episodes, currentIndex = 0, offset = 1))
        assertEquals(episodes[9], adjacentTvEpisode(episodes, currentIndex = 8, offset = 1))
        assertEquals(episodes[9], adjacentTvEpisode(episodes.reversed(), currentIndex = 8, offset = 1))
        val switchedLineEpisodes = episodes.map { it.copy(url = "new-line-${it.index}") }.reversed()
        assertEquals(switchedLineEpisodes.first { it.index == 9 }, adjacentTvEpisode(switchedLineEpisodes, 8, 1))
        assertNull(adjacentTvEpisode(episodes, currentIndex = 23, offset = 1))
        assertNull(adjacentTvEpisode(episodes, currentIndex = 0, offset = -1))
        assertNull(adjacentTvEpisode(episodes, currentIndex = -1, offset = 1))
    }

    @Test fun manualEpisodeButtonsDoNotReplayTheFirstOrLastEpisode() {
        val episodes = (0..23).map { TvEpisode(it, "第${it + 1}集", "url-$it") }.reversed()
        assertEquals(episodes.first { it.index == 1 }, adjacentTvEpisode(episodes, currentIndex = 0, offset = 1))
        assertEquals(episodes.first { it.index == 22 }, adjacentTvEpisode(episodes, currentIndex = 23, offset = -1))
        assertNull(adjacentTvEpisode(episodes, currentIndex = 0, offset = -1))
        assertNull(adjacentTvEpisode(episodes, currentIndex = 23, offset = 1))
    }

    @Test fun fallbackCandidatesPreferOfficialLinesAndCapAtFive() {
        val lines = listOf("资源A", "1080P-官方S", "资源B", "1080P-官方Z", "资源C", "4K海外-官方C", "资源D")
        assertEquals(listOf("1080P-官方S", "1080P-官方Z", "4K海外-官方C", "资源A", "资源B"),
            playbackFallbackCandidates(lines, emptySet(), 5))
        assertEquals(listOf("1080P-官方S", "1080P-官方Z", "4K海外-官方C", "资源B"),
            playbackFallbackCandidates(lines, setOf("资源A"), 4))
        assertTrue(playbackFallbackCandidates(lines, lines.toSet(), 5).isEmpty())
        assertEquals("本集所有线路播放失败", exhaustedPlaybackStatus())
    }

    @Test fun attemptIdentityAndLogAreStableAndLoggedOnce() {
        val first = PlaybackAttempt("默认", false, "user", "s1", 0)
        val second = PlaybackAttempt("默认", false, "user", "s1", 0)
        assertEquals(first.identity, second.identity)
        assertEquals("s1#0#默认#hardware#user", first.identity.logKey)
        assertEquals("attempt line=默认 decode=hardware reason=user result=firstFrame", first.log("firstFrame"))
        assertNull(first.log("timeout"))
        assertEquals("firstFrame", first.result)
        assertTrue(first.identity == second.identity)
        assertFalse(first === second)
    }

    @Test fun decodeAttemptUsesTemporarySoftwareOnlyForMatchingLineAndEpisode() {
        val key = "4K海外-官方C|3"
        val temp = decodeAttempt("4K海外-官方C", 3, softwarePreference = false, tempSoftwareFor = key)
        assertTrue(temp.software)
        assertTrue(temp.temporary)
        assertEquals("fallback", temp.reason)
        val normal = decodeAttempt("1080P-官方Z", 3, softwarePreference = false, tempSoftwareFor = key)
        assertFalse(normal.software)
        assertFalse(normal.temporary)
        assertEquals("user", normal.reason)
        val softPref = decodeAttempt("1080P-官方Z", 3, softwarePreference = true, tempSoftwareFor = null)
        assertTrue(softPref.software)
        assertFalse(softPref.temporary)
    }

    @Test fun firstFrameTimeoutRetriesSoftwareThenFailsOver() {
        assertEquals(FirstFrameTimeoutAction.RETRY_WITH_SOFTWARE, firstFrameTimeoutAction(attemptSoftware = false))
        assertEquals(FirstFrameTimeoutAction.FAILOVER, firstFrameTimeoutAction(attemptSoftware = true))
    }

    @Test fun fallbackChoiceRespectsAttemptCapAndFailedLines() {
        val lines = listOf("资源A", "1080P-官方S", "资源B", "1080P-官方Z", "资源C", "4K海外-官方C", "资源D")
        assertEquals("1080P-官方S", chooseFallbackLine(lines, emptySet(), failedCount = 0))
        assertEquals("1080P-官方Z", chooseFallbackLine(lines, setOf("资源A", "1080P-官方S"), failedCount = 2))
        assertNull(chooseFallbackLine(lines, emptySet(), failedCount = 5))
        assertNull(chooseFallbackLine(lines, lines.toSet(), failedCount = 0))
    }

    @Test fun progressPositionAndResumeBoundariesMatchPlaybackBehavior() {
        assertNull(progressPosition(0L))
        assertNull(progressPosition(-5L))
        assertEquals(1L, progressPosition(1L))
        assertEquals(42_000L, clampResumePosition(42_000L, 10_000L))
        assertEquals(10_000L, clampResumePosition(null, 10_000L))
        assertEquals(10_000L, clampResumePosition(0L, 10_000L))
        assertEquals(86_400_000L, clampResumePosition(Long.MAX_VALUE, 0L))
        assertEquals(0L, clampResumePosition(-1L, -1L))
    }
}
