package org.dpdns.zhuiju

import android.view.KeyEvent
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.Collections

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvProgressTest {
    private data class Call(val path: String, val method: String, val body: JSONObject?, val token: String)

    private class FakeApi : TvApiClient(DEFAULT_BASE, "") {
        val calls = Collections.synchronizedList(mutableListOf<Call>())
        override fun request(path: String, method: String, body: JSONObject?, token: String): JSONObject {
            calls.add(Call(path, method, body, token))
            return JSONObject().put("ok", true)
        }
    }

    private fun snapshot(positionMs: Long = 61_500L) =
        TvProgress.Snapshot("show-a", 3, positionMs, 600_000L, "device-token")

    @Test fun bodyRoundsMillisecondsToSecondsAndKeepsValidDuration() {
        val body = TvProgress.body("show-a", 2, 125_900L, 2_400_000L)!!
        assertEquals("show-a", body.getString("showId"))
        assertEquals(2, body.getInt("idx"))
        assertEquals(125, body.getLong("position"))
        assertEquals(2400, body.getLong("duration"))
    }

    @Test fun bodyRejectsInvalidValuesAndOmitsUnknownDuration() {
        val noDuration = TvProgress.body("show-a", 0, 0L, 0L)!!
        assertEquals(0, noDuration.getLong("position"))
        assertFalse(noDuration.has("duration"))
        assertFalse(TvProgress.body("show-a", 0, 1_000L, -1L)!!.has("duration"))
        assertFalse(TvProgress.body("show-a", 0, 1_000L, 86_401_000L)!!.has("duration"))
        assertNull(TvProgress.body("", 0, 1_000L, 2_000L))
        assertNull(TvProgress.body("show-a", -1, 1_000L, 2_000L))
        assertNull(TvProgress.body("show-a", 0, 86_401_000L, 2_000L))
    }

    @Test fun savePutsProgressToTheExistingAccountEndpoint() {
        val api = FakeApi()
        val sent = TvProgress.save(api, snapshot())
        assertTrue(sent)
        assertEquals(1, api.calls.size)
        val call = api.calls[0]
        assertEquals("/api/user/progress", call.path)
        assertEquals("PUT", call.method)
        assertEquals("device-token", call.token)
        val body = call.body!!
        assertEquals("show-a", body.getString("showId"))
        assertEquals(3, body.getInt("idx"))
        assertEquals(61, body.getLong("position"))
        assertEquals(600, body.getLong("duration"))
    }

    @Test fun saveDoesNothingWithoutTokenOrValidPayload() {
        val api = FakeApi()
        assertFalse(TvProgress.save(api, TvProgress.Snapshot("show-a", 0, 1_000L, 2_000L, "")))
        assertFalse(TvProgress.save(api, TvProgress.Snapshot("", 0, 1_000L, 2_000L, "tok")))
        assertTrue(api.calls.isEmpty())
    }

    @Test fun syncLoopReportsPeriodicallyAndStopsWhenSnapshotEnds() = runBlocking {
        val saved = mutableListOf<TvProgress.Snapshot>()
        var polls = 0
        withTimeout(3_000) {
            TvProgress.syncLoop(20L, {
                polls += 1
                if (polls <= 2) snapshot(positionMs = polls * 10_000L) else null
            }) { saved.add(it) }
        }
        assertEquals(2, saved.size)
        assertEquals(10_000L, saved[0].positionMs)
        assertEquals(20_000L, saved[1].positionMs)
    }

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

    @Test fun fallbackCandidatesPreferOfficialLinesAndCapAtFive() {
        val lines = listOf("资源A", "1080P-官方S", "资源B", "1080P-官方Z", "资源C", "4K海外-官方C", "资源D")
        assertEquals(listOf("1080P-官方S", "1080P-官方Z", "4K海外-官方C", "资源A", "资源B"),
            playbackFallbackCandidates(lines, emptySet(), 5))
        assertEquals(listOf("1080P-官方S", "1080P-官方Z", "4K海外-官方C", "资源B"),
            playbackFallbackCandidates(lines, setOf("资源A"), 4))
        assertTrue(playbackFallbackCandidates(lines, lines.toSet(), 5).isEmpty())
        assertEquals("本集线路都在失败", exhaustedPlaybackStatus())
    }

    @Test fun focusRetryOnlySucceedsWhenRequestReturnsTrue() = runBlocking {
        var calls = 0
        val ok = retryFocusRequest(attempts = 3, delayMs = 0L) {
            calls++
            calls == 3
        }
        assertTrue(ok)
        assertEquals(3, calls)
        var alwaysFalseCalls = 0
        val failed = retryFocusRequest(attempts = 2, delayMs = 0L) {
            alwaysFalseCalls++
            false
        }
        assertFalse(failed)
        assertEquals(2, alwaysFalseCalls)
    }
}
