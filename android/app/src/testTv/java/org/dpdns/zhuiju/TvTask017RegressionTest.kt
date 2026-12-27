package org.dpdns.zhuiju

import android.content.Context
import android.view.View
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** TV 0.1.17：倍速缓冲换算、8 秒首帧/卡住切线、5xx 一次重试、4xx/解码错立即切、缓存只在首帧后写入。 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvTask017RegressionTest {

    @Test fun lineOrderingWithCacheWithoutCacheAndWithoutOfficial1080() {
        val lines = listOf("默认", "资源A", "1080P-官方D·英语", "1080p-官方R", "1080P-官方Z", "资源A")
        // 有缓存：缓存成功线路第一，其后 1080P 官方（接口序），再其余（接口序），同名不重复
        assertEquals(
            listOf("资源A", "1080P-官方D·英语", "1080p-官方R", "1080P-官方Z", "默认"),
            orderedAutoLineNames(lines, cachedLine = "资源A"),
        )
        assertEquals(
            listOf("默认", "1080P-官方D·英语", "1080p-官方R", "1080P-官方Z", "资源A"),
            orderedAutoLineNames(lines, cachedLine = "默认"),
        )
        // 无缓存（含缓存名不在本集线路里）：1080P 官方接口序在前，其余接口序在后
        assertEquals(
            listOf("1080P-官方D·英语", "1080p-官方R", "1080P-官方Z", "默认", "资源A"),
            orderedAutoLineNames(lines, cachedLine = null),
        )
        assertEquals(
            listOf("1080P-官方D·英语", "1080p-官方R", "1080P-官方Z", "默认", "资源A"),
            orderedAutoLineNames(lines, cachedLine = "别的片子的线路"),
        )
        // 没有 1080P 官方线路：纯接口顺序（4K 官方 / 1080P 无官方 / 只有官方字样都不进第②组）
        assertEquals(
            listOf("默认", "4K海外-官方C", "官方B", "1080P高清"),
            orderedAutoLineNames(listOf("默认", "4K海外-官方C", "官方B", "1080P高清"), null),
        )
    }

    @Test fun startupSevenSecondsStaysAndEightSecondsSwitchesOncePerLine() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R", "1080P-官方D"))
        s.start("默认", nowMs = 1_000L)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(1_000L + 7_000L).type)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(1_000L + 7_999L).type)
        assertEquals("默认", s.currentLine)
        val d = s.tick(1_000L + 8_000L)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, d.type)
        assertEquals("1080P-官方R", d.nextLine)
        assertEquals("1080P-官方R", s.currentLine)
        assertEquals(listOf("默认", "1080P-官方R"), s.triedLines)
        // 下一条新线路有自己完整的 8 秒预算
        assertEquals(LineSwitchDecisionType.STAY, s.tick(8_000L + 1_000L + 7_999L).type)
    }

    @Test fun http5xxRetriesOnceWithinEightSecondsAndSucceedsWithoutSwitching() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
        s.start("默认", 0L)
        val retry = s.onHttpError(502, nowMs = 500L)
        assertEquals(LineSwitchDecisionType.RETRY_SAME_LINE_5XX, retry.type)
        assertEquals("默认", s.currentLine)
        assertTrue(s.retried5xx)
        assertEquals("重试同一条线路不应重复排队", listOf("默认"), s.triedLines)
        assertTrue("首次出首帧才返回可写缓存标记", s.onFirstFrame(nowMs = 2_000L))
        assertFalse("同一次尝试重复首帧回调不再重复写缓存", s.onFirstFrame(nowMs = 2_100L))
        assertEquals(LineSwitchDecisionType.STAY, s.tick(60_000L).type)
    }

    @Test fun http5xxSecondFailureSwitchesImmediatelyAndDoesNotExtendEightSecondWindow() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
        s.start("默认", 0L)
        assertEquals(LineSwitchDecisionType.RETRY_SAME_LINE_5XX, s.onHttpError(502, 500L).type)
        // 重试后仍失败：立即切，不再第三次重试
        val failAgain = s.onHttpError(503, nowMs = 1_200L)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, failAgain.type)
        assertEquals("1080P-官方R", failAgain.nextLine)
        assertTrue(failAgain.previousLineRetried5xx)
        assertEquals(1_200L, failAgain.waitedMs)

        // 5xx 重试后一直不出首帧：仍受原线路开始时刻的 8 秒上限约束（第 8 秒切，而不是重试后第 8 秒）
        val s2 = LineSwitchSession(listOf("A", "B"))
        s2.start("A", 0L)
        s2.onHttpError(502, 1_000L)
        assertEquals(LineSwitchDecisionType.STAY, s2.tick(7_999L).type)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, s2.tick(8_000L).type)
    }

    @Test fun http4xxSwitchesImmediatelyWithoutRetry() {
        for (code in listOf(400, 401, 403, 404, 416)) {
            val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
            s.start("默认", 0L)
            val d = s.onHttpError(code, nowMs = 50L)
            assertEquals("HTTP $code must switch immediately", LineSwitchDecisionType.SWITCH_LINE, d.type)
            assertEquals("1080P-官方R", d.nextLine)
            assertEquals(50L, d.waitedMs)
            assertFalse(s.retried5xx)
        }
    }

    @Test fun decodeOrFormatErrorDoesNotRetryInAutoMode() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
        s.start("默认", 0L)
        val d = s.onImmediateFailure("decode_or_format_error", nowMs = 200L)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, d.type)
        assertEquals("1080P-官方R", d.nextLine)
        assertFalse(s.retried5xx)
    }

    @Test fun midPlaybackStallUnderEightSecondsStaysAndAtEightSecondsSwitchesWithProgress() {
        val s = LineSwitchSession(listOf("1080P-官方R", "1080P-官方D"))
        s.start("1080P-官方R", 0L)
        s.onFirstFrame(500L)
        s.updatePosition(positionMs = 125_000L)
        s.onStall(buffering = true, playWhenReady = true, nowMs = 10_000L)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(17_000L).type) // 卡 7 秒不切
        assertEquals("1080P-官方R", s.currentLine)
        val d = s.tick(18_000L) // 卡满 8 秒
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, d.type)
        assertEquals("1080P-官方D", d.nextLine)
        assertEquals(125_000L, d.resumeMs) // 切过去接着当前进度播

        // 不满 8 秒就恢复缓冲：不切，也不记卡顿起点残留
        val s2 = LineSwitchSession(listOf("A", "B"))
        s2.start("A", 0L)
        s2.onFirstFrame(100L)
        s2.onStall(true, true, 5_000L)
        s2.onStall(false, true, 12_500L)
        assertEquals(LineSwitchDecisionType.STAY, s2.tick(60_000L).type)

        // 用户暂停时出现的 BUFFERING 不算卡住
        val s3 = LineSwitchSession(listOf("A", "B"))
        s3.start("A", 0L)
        s3.onFirstFrame(100L)
        s3.onStall(true, false, 5_000L)
        assertEquals(LineSwitchDecisionType.STAY, s3.tick(50_000L).type)
    }

    @Test fun allLinesFailStopsWithoutLoopAndManualPickAfterwardsStillPlays() {
        val s = LineSwitchSession(listOf("1080P-官方R", "默认", "资源A"))
        s.start("1080P-官方R", 0L)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, s.onHttpError(403, 100L).type)
        // 切到第二条「默认」：首次 5xx 先重试一次，重试仍 5xx 再切第三条
        assertEquals(LineSwitchDecisionType.RETRY_SAME_LINE_5XX, s.onHttpError(502, 200L).type)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, s.onHttpError(502, 300L).type)
        val last = s.onHttpError(404, 400L)
        assertEquals(LineSwitchDecisionType.ALL_FAILED, last.type)
        assertTrue(s.finished)
        assertEquals(listOf("1080P-官方R", "默认", "资源A"), s.triedLines)

        // 之后再过 60 秒或收到任何错误都不再切任何线路（不循环）
        repeat(5) {
            assertEquals(LineSwitchDecisionType.STAY, s.tick(10_000L + it * 10_000L).type)
            assertEquals(LineSwitchDecisionType.STAY, s.onHttpError(502, 60_000L).type)
        }
        assertEquals(3, s.triedLines.size)

        // 用户手动选线后仍可播：进入手动会话、保留续播位置、后续不再自动切换
        s.beginManual("手动官方Z", nowMs = 70_000L, resumePositionMs = 45_000L)
        assertTrue(s.manual)
        assertFalse(s.finished)
        assertFalse(s.manualFailed)
        assertEquals("手动官方Z", s.currentLine)
        assertEquals(45_000L, s.lastPositionMs)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(90_000L).type)
        assertTrue("手动线路出首帧同样会写成功缓存标记", s.onFirstFrame(90_100L))
    }

    @Test fun manuallySelectedLineNeverAutoSwitchesOnTimeoutStallHttpOrDecodeError() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"), manual = true)
        s.beginManual("默认", nowMs = 0L, resumePositionMs = 12_000L)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(60_000L).type) // 超时不切
        s.onStall(buffering = true, playWhenReady = true, nowMs = 70_000L)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(100_000L).type) // 卡住 30 秒也不切
        assertEquals(LineSwitchDecisionType.MANUAL_LINE_FAILED, s.onHttpError(403, 110_000L).type) // 手动失败只报错不换线

        val s2 = LineSwitchSession(listOf("A", "B"), manual = true)
        s2.beginManual("A", 0L)
        assertEquals(LineSwitchDecisionType.MANUAL_LINE_FAILED, s2.onImmediateFailure("decode_error", 10L).type)
        val s3 = LineSwitchSession(listOf("A", "B"), manual = true)
        s3.beginManual("A", 0L)
        assertEquals(LineSwitchDecisionType.MANUAL_LINE_FAILED, s3.onHttpError(500, 10L).type)
    }

    @Test fun bufferDurationsScaleOnlyMinAndMaxAndCapMaxAt180s() {
        val b1 = tvBufferDurationsForSpeed(1f)
        assertEquals(50_000L, b1.minBufferMs)
        assertEquals(50_000L, b1.maxBufferMs)

        val b2 = tvBufferDurationsForSpeed(2f)
        assertEquals(100_000L, b2.minBufferMs)
        assertEquals(100_000L, b2.maxBufferMs)

        val b25 = tvBufferDurationsForSpeed(2.5f)
        assertEquals(125_000L, b25.minBufferMs)
        assertEquals(125_000L, b25.maxBufferMs)

        val b3 = tvBufferDurationsForSpeed(3f)
        assertEquals(150_000L, b3.minBufferMs)
        assertEquals(150_000L, b3.maxBufferMs)

        for (b in listOf(b1, b2, b25, b3)) {
            assertEquals("bufferForPlayback 不放大", 2_500L, b.bufferForPlaybackMs)
            assertEquals("bufferForPlaybackAfterRebuffer 不放大", 5_000L, b.bufferForPlaybackAfterRebufferMs)
        }
        // 180 秒媒体时长上限（更高倍速验证封顶逻辑；TV 档位本身 1~3 倍内也验证上限值）
        assertEquals(180_000L, MAX_BUFFER_MEDIA_MS)
        assertEquals(180_000L, tvBufferDurationsForSpeed(4f).maxBufferMs)
        assertTrue(tvBufferDurationsForSpeed(3f).maxBufferMs <= 180_000L)
    }

    /** 协调器级验证：线路缓存只在真的出第一帧后写入；未出首帧的失败线路不会写或覆盖缓存。 */
    @Test fun lineCacheWrittenOnlyAfterFirstFrameNotOnStartOrFailure() {
        val context = RuntimeEnvironment.getApplication()
        val data = FakeTvData().apply {
            customLines = listOf(
                TvLine("默认", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8"))),
                TvLine("1080P-官方R", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/official-r.m3u8"))),
                TvLine("1080P-官方D", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/official-d.m3u8"))),
            )
        }
        val created = mutableListOf<RecordingCoordinatorPlayer>()
        val oldFactory = tvPlayerFactory
        tvPlayerFactory = { _: Context -> RecordingCoordinatorPlayer().also { created.add(it) } }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        try {
            val detail = data.detail("s1")
            val show = detail.show
            val host = object : PlaybackHost {
                override fun currentShow(): TvShow = show
                override fun currentDetail(): TvShowDetail? = detail
                override fun isPlaybackPage(): Boolean = true
                override fun onPlaybackScreen() {}
                override fun onControlsShown() {}
                override fun onSelectedLineChanged(lineName: String) {}
                override fun onStatusChanged(message: String) {}
                override fun onToast(message: String) {}
            }
            val noopAccount = object : TvAccountService {
                override fun isLoggedIn(): Boolean = false
                override fun currentUser(): TvAccountUser? = null
                override fun bearerToken(): String? = null
                override fun restoreSession(): TvAccountUser? = null
                override fun login(username: String, password: String): TvAccountUser = throw UnsupportedOperationException()
                override fun logout() {}
                override fun fetchProgress(showId: String): TvAccountProgress? = null
                override fun uploadSnapshot(snapshot: TvProgress.Snapshot, onError: (Exception) -> Unit) {}
            }
            val coordinator = PlaybackCoordinator(scope, context, data, host, speedProvider = { 1f }, account = noopAccount)
            assertNull(data.lastLine(show.id))

            // 1) 无缓存自动起播：第②组「1080P-官方R」最先试；尚未出首帧 → 缓存必须仍是 null
            coordinator.startEpisode(detail.lines.first().episodes.first(), "默认")
            org.robolectric.shadows.ShadowLooper.runUiThreadTasks()
            assertEquals(1, created.size)
            assertTrue(created[0].urls.single().contains("official-r.m3u8"))
            assertNull("起播未出首帧不能写缓存", data.lastLine(show.id))

            // 2) 第一条线路 4xx 立即失败切到下一条（1080P-官方D），失败线路没出首帧仍不写缓存
            created[0].emitError(httpCode = 403)
            assertEquals(2, created.size)
            assertTrue(created[1].urls.single().contains("official-d.m3u8"))
            assertNull("失败线路未出首帧不能写缓存", data.lastLine(show.id))

            // 3) 第二条线路真正出第一帧 → 写入缓存
            created[1].emitFirstFrame()
            assertEquals("1080P-官方D", data.lastLine(show.id))

            // 4) 手动选另一条线路「默认」：手动开始本身也不写缓存，出了首帧才更新
            val defaultLine = detail.lines.first { it.name == "默认" }
            assertTrue(coordinator.selectManualLine("默认", listOf(defaultLine), 0))
            assertEquals(3, created.size)
            assertEquals("手动线路未出首帧时保留上一次成功缓存", "1080P-官方D", data.lastLine(show.id))
            created[2].emitFirstFrame()
            assertEquals("默认", data.lastLine(show.id))
            coordinator.release()
        } finally {
            scope.cancel()
            tvPlayerFactory = oldFactory
        }
    }

    private class RecordingCoordinatorPlayer : TvPlayer {
        val urls = mutableListOf<String>()
        private val listeners = mutableListOf<Player.Listener>()
        var positionMs = 0L
        override val currentPosition: Long get() = positionMs
        override val duration: Long get() = 600_000L
        override val playbackState: Int get() = Player.STATE_READY
        override val isPlaying: Boolean get() = false
        override fun prepare(url: String, hls: Boolean) { urls.add(url) }
        override fun setPlayWhenReady(playWhenReady: Boolean) {}
        override fun seekTo(positionMs: Long) { this.positionMs = positionMs }
        override fun setSpeed(speed: Float) {}
        override fun seekBack() {}
        override fun seekForward() {}
        override fun play() {}
        override fun pause() {}
        override fun release() {}
        override fun addListener(listener: Player.Listener) { listeners.add(listener) }
        override fun createView(context: Context): View = View(context)

        fun emitFirstFrame() { listeners.toList().forEach { it.onRenderedFirstFrame() } }
        fun emitError(httpCode: Int) {
            val e = PlaybackException("HTTP $httpCode error", null, PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS)
            listeners.toList().forEach { it.onPlayerError(e) }
        }
    }
}
