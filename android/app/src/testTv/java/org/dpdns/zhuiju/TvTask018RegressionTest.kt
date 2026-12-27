package org.dpdns.zhuiju

import android.content.Context
import android.net.Uri
import android.os.Looper
import androidx.media3.common.C
import androidx.media3.datasource.DataSpec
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
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.time.Duration

/** TV 0.1.18：每条线路两段计时（/play 响应头 15s + 出画面 8s）、5xx 分段重试、MP4 兜底与地址记忆。 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvTask018RegressionTest {

    @Test fun stage1FourteenSecondsNoHeadersStaysAndFifteenSecondsSwitches() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
        s.start("默认", 0L)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(14_000L).type)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(14_999L).type)
        assertEquals("默认", s.currentLine)
        val d = s.tick(15_000L)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, d.type)
        assertEquals("1080P-官方R", d.nextLine)
        assertTrue(d.attemptLog.contains("stage1=timeout@15000ms"))
    }

    @Test fun stage1TwelveSecondsThenStage2SevenSecondsFirstFrameStaysTotalNineteenSeconds() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
        s.start("默认", 0L)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(11_999L).type)
        assertEquals(LineSwitchDecisionType.STAY, s.onPlayResponseHeaders(302, 12_000L).type)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(19_000L - 1L).type) // 第二段 7 秒内
        assertTrue(s.onFirstFrame(19_000L))
        assertEquals(LineSwitchDecisionType.STAY, s.tick(60_000L).type)
        val log = s.attemptLog()
        assertTrue(log, log.contains("stage1=302@12000ms"))
        assertTrue(log, log.contains("stage2=firstFrame@7000ms"))
        assertTrue(log, log.contains("mp4Fallback=false"))
    }

    @Test fun stage2EightSecondsWithoutFirstFrameSwitches() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
        s.start("默认", 0L)
        s.onPlayResponseHeaders(302, 2_000L)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(2_000L + 7_999L).type)
        val d = s.tick(2_000L + 8_000L)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, d.type)
        assertEquals("1080P-官方R", d.nextLine)
        assertTrue(d.attemptLog.contains("stage2=timeout@8000ms"))
    }

    @Test fun playHttp502AtElevenSecondsRetriesSameLineAnd302AtFourteenSecondsSucceeds() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
        s.start("默认", 0L)
        val retry = s.onHttpError(502, 11_000L)
        assertEquals(LineSwitchDecisionType.RETRY_STAGE1_5XX, retry.type)
        assertEquals("默认", s.currentLine)
        assertEquals(LineSwitchDecisionType.STAY, s.onPlayResponseHeaders(302, 14_000L).type)
        assertEquals("默认", s.currentLine)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(14_000L + 7_999L).type)
        assertTrue(s.onFirstFrame(14_000L + 8_000L - 1L))
        assertEquals(LineSwitchDecisionType.STAY, s.tick(60_000L).type)
        val log = s.attemptLog()
        assertTrue(log, log.contains("502@11000ms,retry"))
        assertTrue(log, log.contains("302@14000ms"))
    }

    @Test fun stage1RetryNoResponseBeforeFifteenSecondsSwitches() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
        s.start("默认", 0L)
        assertEquals(LineSwitchDecisionType.RETRY_STAGE1_5XX, s.onHttpError(502, 11_000L).type)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(14_999L).type)
        val d = s.tick(15_000L)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, d.type)
        assertEquals("1080P-官方R", d.nextLine)
    }

    @Test fun play4xxSwitchesImmediatelyWithoutRetry() {
        for (code in listOf(400, 401, 403, 404)) {
            val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
            s.start("默认", 0L)
            val d = s.onHttpError(code, 100L)
            assertEquals(LineSwitchDecisionType.SWITCH_LINE, d.type)
            assertEquals("1080P-官方R", d.nextLine)
            assertFalse(s.retried5xx)
        }
    }

    @Test fun malformedHlsMp4FallbackPlaysWithNewEightSecondWindow() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"))
        s.start("默认", 0L)
        s.onPlayResponseHeaders(302, 1_000L)
        val d = s.onMp4Fallback("formatError", 1_500L)
        assertEquals(LineSwitchDecisionType.MP4_FALLBACK, d.type)
        assertTrue(s.mp4FallbackTried)
        assertTrue(s.inMp4Fallback)
        // 新 8 秒窗口从 1500ms 起算
        assertEquals(LineSwitchDecisionType.STAY, s.tick(1_500L + 7_999L).type)
        assertTrue(s.onFirstFrame(1_500L + 8_000L))
        assertEquals(LineSwitchDecisionType.STAY, s.tick(60_000L).type)
        val log = s.attemptLog()
        assertTrue(log, log.contains("formatError@500ms"))
        assertTrue(log, log.contains("mp4Fallback=true"))
        assertTrue(log, log.contains("mp4FallbackFirstFrame@8000ms"))
    }

    @Test fun mp4FallbackFailureSwitchesOnceAndDoesNotRetryFallback() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R", "资源A"))
        s.start("默认", 0L)
        s.onPlayResponseHeaders(302, 1_000L)
        assertEquals(LineSwitchDecisionType.MP4_FALLBACK, s.onMp4Fallback("formatError", 1_500L).type)
        val d = s.onHttpError(502, 2_000L)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, d.type)
        assertEquals("1080P-官方R", d.nextLine)
        assertFalse(d.type == LineSwitchDecisionType.RETRY_STAGE2_5XX)
        assertTrue(d.attemptLog.contains("mp4Fallback=true"))
        assertEquals(listOf("默认", "1080P-官方R"), s.triedLines)
        // 新线路同样有完整两段预算，且新线路自己也能兜底一次；同一线路不能重复兜底
        assertEquals(LineSwitchDecisionType.STAY, s.onPlayResponseHeaders(302, 2_100L).type)
        assertEquals(LineSwitchDecisionType.MP4_FALLBACK, s.onMp4Fallback("formatError", 2_200L).type)
        assertEquals(LineSwitchDecisionType.STAY, s.onMp4Fallback("formatError", 2_300L).type)
        val failAgain = s.onHttpError(403, 2_400L)
        assertEquals(LineSwitchDecisionType.SWITCH_LINE, failAgain.type)
        assertEquals("资源A", failAgain.nextLine)
    }

    @Test fun manualLineStage1TimeoutDoesNotAutoSwitch() {
        val s = LineSwitchSession(listOf("默认", "1080P-官方R"), manual = true)
        s.beginManual("默认", 0L)
        assertEquals(LineSwitchDecisionType.STAY, s.tick(14_999L).type)
        val d = s.tick(15_000L)
        assertEquals(LineSwitchDecisionType.MANUAL_LINE_FAILED, d.type)
        assertEquals("默认", s.currentLine)
        assertEquals(listOf<String>(), s.triedLines)
        // 手动线路 MP4 兜底同样允许，兜底失败仍只提示不自动切
        val m = LineSwitchSession(listOf("默认", "1080P-官方R"), manual = true)
        m.beginManual("默认", 0L)
        m.onPlayResponseHeaders(302, 500L)
        assertEquals(LineSwitchDecisionType.MP4_FALLBACK, m.onMp4Fallback("formatError", 600L).type)
        assertEquals(LineSwitchDecisionType.MANUAL_LINE_FAILED, m.onHttpError(403, 700L).type)
    }

    @Test fun coordinatorRequestsPlayOnlyOnceAndUsesSameRequestForStageBoundary() {
        val context = RuntimeEnvironment.getApplication()
        val data = FakeTvData().apply {
            customLines = listOf(
                TvLine("默认", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8"))),
            )
        }
        val players = mutableListOf<FakeTvPlayer>()
        val oldFactory = tvPlayerFactory
        tvPlayerFactory = { _: Context -> FakeTvPlayer().also { it.autoResponseHeaders = false; it.autoFirstFrameOnListen = false; players.add(it) } }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        try {
            val (coordinator, host, detail) = coordinatorFor(data, context, scope)
            coordinator.startEpisode(detail.lines.first().episodes.first(), "默认")
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            assertEquals("不应为计时额外请求 /play", 1, players.size)
            assertEquals(1, players[0].preparedUrls.size)
            // 第一段响应头来自同一个播放器请求，不新建播放器/不重发 /play
            players[0].emitResponseHeaders(302)
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, players.size)
            assertEquals(1, players[0].preparedUrls.size)
            players[0].signalFirstFrame()
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, players.size)
            assertEquals("默认", data.lastLine(detail.show.id))
            coordinator.release()
        } finally {
            scope.cancel()
            tvPlayerFactory = oldFactory
        }
    }

    @Test fun coordinatorSwitchCancelsOldRequestByReleasingPlayer() {
        val context = RuntimeEnvironment.getApplication()
        val data = FakeTvData().apply {
            customLines = listOf(
                TvLine("默认", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8"))),
                TvLine("1080P-官方R", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/official-r.m3u8"))),
            )
        }
        val players = mutableListOf<FakeTvPlayer>()
        val oldFactory = tvPlayerFactory
        tvPlayerFactory = { _: Context -> FakeTvPlayer().also { it.autoResponseHeaders = false; it.autoFirstFrameOnListen = false; players.add(it) } }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        try {
            val (coordinator, _, detail) = coordinatorFor(data, context, scope)
            coordinator.startEpisode(detail.lines.first().episodes.first(), "默认")
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, players.size)
            // 第一段 15 秒无响应头：切下一条并释放旧播放器（取消仍在进行的 /play 请求）
            Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(15_001L))
            assertEquals(2, players.size)
            assertTrue("切线时旧请求必须被取消（释放旧播放器）", players[0].released > 0)
            assertTrue(players[0].preparedUrls.single().contains("official-r.m3u8"))
            assertTrue(players[1].preparedUrls.single().contains("default.m3u8"))
            coordinator.release()
        } finally {
            scope.cancel()
            tvPlayerFactory = oldFactory
        }
    }

    @Test fun coordinatorMp4FallbackUsesFinalUrlWithoutSecondPlayAndRemembersForEpisode() {
        val context = RuntimeEnvironment.getApplication()
        val data = FakeTvData().apply {
            customLines = listOf(
                TvLine("默认", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8"))),
                TvLine("1080P-官方R", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/official-r.m3u8"))),
            )
        }
        val players = mutableListOf<FakeTvPlayer>()
        val oldFactory = tvPlayerFactory
        tvPlayerFactory = { _: Context -> FakeTvPlayer().also { it.autoResponseHeaders = false; it.autoFirstFrameOnListen = false; players.add(it) } }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        try {
            val (coordinator, _, detail) = coordinatorFor(data, context, scope)
            coordinator.startEpisode(detail.lines.first().episodes.first(), "默认")
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, players.size)
            assertTrue(players[0].preparedUrls.single().contains("official-r.m3u8"))
            assertEquals(listOf(true), players[0].preparedHls)
            players[0].emitResponseHeaders(302)
            players[0].emitFinalMediaUrl("https://cdn.example/video.mp4")
            players[0].failMalformedHls()
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            // 兜底：同线路用已拿到的最终地址按 MP4 重试，不再请求 /play
            assertEquals(2, players.size)
            assertEquals(listOf("https://cdn.example/video.mp4"), players[1].preparedUrls)
            assertEquals(listOf(false), players[1].preparedHls)
            players[1].signalFirstFrame()
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            assertEquals("1080P-官方R", data.lastLine(detail.show.id))
            // 重试本集：记住「这个地址当 MP4 播」，不再请求 /play
            coordinator.retryCurrent()
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            assertEquals(3, players.size)
            assertEquals(listOf("https://cdn.example/video.mp4"), players[2].preparedUrls)
            assertEquals(listOf(false), players[2].preparedHls)
            coordinator.release()
        } finally {
            scope.cancel()
            tvPlayerFactory = oldFactory
        }
    }

    @Test fun playbackDataSourceReadsFullBodyWithoutDoubleCountingRemaining() {
        val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val payload = ByteArray(200_000) { (it % 251).toByte() }
        val serverThread = Thread {
            runCatching {
                server.accept().use { sock ->
                    sock.soTimeout = 3_000
                    val req = ByteArray(4096)
                    sock.getInputStream().read(req)
                    val header = "HTTP/1.1 200 OK\r\nContent-Length: ${payload.size}\r\nContent-Type: video/mp4\r\nConnection: close\r\n\r\n"
                    val out = sock.getOutputStream()
                    out.write(header.toByteArray(Charsets.US_ASCII))
                    out.write(payload)
                    out.flush()
                }
            }
        }
        serverThread.start()
        try {
            val url = "http://127.0.0.1:${server.localPort}/video.mp4"
            val factory = PlaybackHttpDataSourceFactory(userAgent = "test", connectTimeoutMs = 3_000, readTimeoutMs = 3_000)
            factory.beginAttempt(url, null)
            val ds = factory.createDataSource()
            val len = ds.open(DataSpec(Uri.parse(url)))
            assertEquals(payload.size.toLong(), len)
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            while (true) {
                val n = ds.read(buf, 0, buf.size)
                if (n == C.RESULT_END_OF_INPUT) break
                assertTrue("read 不能返回负数: $n", n > 0)
                out.write(buf, 0, n)
            }
            ds.close()
            assertEquals(payload.size, out.size())
            assertTrue(payload.contentEquals(out.toByteArray()))
        } finally {
            runCatching { server.close() }
            serverThread.join(3_000)
        }
    }

    private fun coordinatorFor(data: FakeTvData, context: Context, scope: CoroutineScope): Triple<PlaybackCoordinator, PlaybackHost, TvShowDetail> {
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
        return Triple(coordinator, host, detail)
    }
}
