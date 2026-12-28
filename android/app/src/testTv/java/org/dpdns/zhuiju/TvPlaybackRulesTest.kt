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

    // 0.1.17 契约变更：自动首帧超时统一 8 秒（不再区分 4K 12s / 手动 15s）。
    @Test fun attemptLogAndUnifiedEightSecondTimeoutRules() {
        assertEquals("attempt line=4K海外-官方C decode=software reason=fallback result=timeout", tvAttemptLog("4K海外-官方C", true, "fallback", "timeout"))
        assertEquals("attempt line=默认 decode=hardware reason=user result=firstFrame", tvAttemptLog("默认", false, "user", "firstFrame"))
        assertEquals(8_000L, AUTO_FIRST_FRAME_TIMEOUT_MS)
        assertEquals(8_000L, AUTO_STALL_TIMEOUT_MS)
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

    // 0.1.17 契约变更：缓存成功线路优先，其次 1080P 官方，再其余接口序；不再只取 5 条；失败文案更新。
    @Test fun fallbackCandidatesUseCacheThenOfficial1080ThenRestWithoutFiveCap() {
        val lines = listOf("资源A", "1080P-官方S", "资源B", "1080P-官方Z", "资源C", "4K海外-官方C", "资源D")
        assertEquals(listOf("1080P-官方S", "1080P-官方Z", "资源A", "资源B", "资源C", "4K海外-官方C", "资源D"),
            playbackFallbackCandidates(lines, emptySet()))
        assertEquals(listOf("资源B", "1080P-官方S", "1080P-官方Z", "资源A"),
            playbackFallbackCandidates(lines, emptySet(), 4, cachedLine = "资源B"))
        assertTrue(playbackFallbackCandidates(lines, lines.toSet()).isEmpty())
        assertEquals("所有线路都播放失败", exhaustedPlaybackStatus())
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

    @Test fun lineAttemptLogsSoftwareFallbackFalseByDefaultAndTrueWhenTemporarySoftwareWasUsed() {
        val session = LineSwitchSession(listOf("默认"))
        session.start("默认", 0L)
        assertTrue(session.attemptLog().endsWith("softwareFallback=false"))
        assertTrue(session.attemptLog(softwareFallback = true).endsWith("softwareFallback=true"))
    }

    @Test fun failedLineAttemptLogCarriesTemporarySoftwareFallbackMarker() {
        val session = LineSwitchSession(listOf("默认"))
        session.start("默认", 0L)
        session.markSoftwareFallbackUsed()
        val failure = session.onImmediateFailure("decode_error", 100L)
        assertTrue(failure.attemptLog.endsWith("softwareFallback=true"))
    }

    @Test fun playbackStatsReportDecoderAccelerationSoftwareAndPreferenceWithoutUnicodePlaceholder() {
        assertEquals("hardware", decoderTypeLabel(true, false))
        assertEquals("software", decoderTypeLabel(false, true))
        assertEquals("n/a", decoderTypeLabel(null, null))
        assertEquals("decoder=c2.android.avc.decoder decoderType=software hardwareAccelerated=false softwareOnly=true softwareDecodingSetting=false",
            playStatsDecoderFields("c2.android.avc.decoder", false, true, false))
        assertEquals("decoder=n/a decoderType=n/a hardwareAccelerated=n/a softwareOnly=n/a softwareDecodingSetting=true",
            playStatsDecoderFields(null, null, null, true))
        assertFalse(playStatsDecoderFields(null, null, null, false).contains("取不到"))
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

    // 0.1.18：第一段收到响应头后，第二段 8 秒没出首帧直接切下一条线路，不再同线路临时切软解重试。
    @Test fun firstFrameTimeoutSwitchesLineDirectlyWithoutSoftwareRetry() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方S"))
        s.start("默认", 0L)
        assertEquals(LineSwitchDecisionType.STAY, s.onPlayResponseHeaders(302, 100L).type)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(100L + 7_999L).type)
        val d = s.tick(100L + 8_000L)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, d.type)
        assertEquals("1080P-官方S", d.nextLine)
    }

    // 0.1.17 契约变更：默认不再按 5 条截断（按完整队列逐条不重试）；仍支持显式 maxAttempts。
    @Test fun fallbackChoiceSkipsFailedAndSupportsExplicitCap() {
        val lines = listOf("资源A", "1080P-官方S", "资源B", "1080P-官方Z", "资源C", "4K海外-官方C", "资源D")
        assertEquals("1080P-官方S", chooseFallbackLine(lines, emptySet(), failedCount = 0))
        assertEquals("1080P-官方Z", chooseFallbackLine(lines, setOf("资源A", "1080P-官方S"), failedCount = 2))
        assertEquals("1080P-官方S", chooseFallbackLine(lines, emptySet(), failedCount = 5))
        assertNull(chooseFallbackLine(lines, emptySet(), failedCount = 1, maxAttempts = 1))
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
