package org.dpdns.zhuiju

import android.content.Context
import android.view.LayoutInflater
import android.view.View
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import java.util.Locale
import androidx.media3.ui.PlayerView

/**
 * 已修改：把 Media3 ExoPlayer 包成最小接口，生产行为不变，单元测试可注入离线假播放器。
 */
internal interface TvPlayer {
    val currentPosition: Long
    val duration: Long
    val playbackState: Int
    val isPlaying: Boolean
    fun prepare(url: String, hls: Boolean)
    fun setPlayWhenReady(playWhenReady: Boolean)
    fun seekTo(positionMs: Long)
    fun setSpeed(speed: Float)
    fun seekBack()
    fun seekForward()
    fun play()
    fun pause()
    fun release()
    fun addListener(listener: Player.Listener)
    fun createView(context: Context): View
    fun setNetworkObserver(observer: TvNetworkObserver?) {}
}

@androidx.media3.common.util.UnstableApi
internal class ExoPlayback(context: Context, private val softwareDecoding: Boolean = false) : TvPlayer {
    // 0.1.18：自定义 DataSource 在同一请求内手动跟随重定向，收到 /play 首个响应头即回调（两段计时分界点）。
    private val httpDataSourceFactory = PlaybackHttpDataSourceFactory(
        userAgent = "ZhuijuTV/0.2.0",
        connectTimeoutMs = 15_000,
        readTimeoutMs = 25_000,
        allowCrossProtocolRedirects = false,
    )
    private var networkObserver: TvNetworkObserver? = null
    private val loadErrorPolicy = object : DefaultLoadErrorHandlingPolicy() {
        override fun getMinimumLoadableRetryCount(dataType: Int): Int =
            if (dataType == C.DATA_TYPE_MANIFEST) 0 else 1

        override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long =
            if (loadErrorInfo.mediaLoadData.dataType == C.DATA_TYPE_MANIFEST) C.TIME_UNSET else super.getRetryDelayMsFor(loadErrorInfo)
    }
    private val softwareCodecSelector = MediaCodecSelector { mimeType, requiresSecureDecoder, requiresTunnelingDecoder ->
        MediaCodecSelector.DEFAULT.getDecoderInfos(mimeType, requiresSecureDecoder, requiresTunnelingDecoder)
            .filter { info -> info.name.startsWith("c2.android.") || info.name.startsWith("OMX.google.") }
    }
    private val renderersFactory = DefaultRenderersFactory(context)
        .setEnableDecoderFallback(true)
        .setMediaCodecSelector(if (softwareDecoding) softwareCodecSelector else MediaCodecSelector.DEFAULT)
    private val speedLoadControl = SpeedAwareLoadControl()
    private val exoPlayer: ExoPlayer = ExoPlayer.Builder(context, renderersFactory)
        .setMediaSourceFactory(
            DefaultMediaSourceFactory(context)
                .setDataSourceFactory(httpDataSourceFactory)
                .setLoadErrorHandlingPolicy(loadErrorPolicy)
        )
        .setLoadControl(speedLoadControl)
        .build()

    // 仅 debug 包启用的播放统计：每 10 秒输出倍速/缓冲/卡顿/丢帧/分辨率码率/解码器，用于区分缓冲不足与解码丢帧。
    private val statsHandler = if (BuildConfig.DEBUG) Handler(Looper.getMainLooper()) else null
    private var statsReleased = false
    private var statsDecoderName: String? = null
    private var statsDecoderHardware: Boolean? = null
    private var statsDecoderSoftwareOnly: Boolean? = null
    private var statsDroppedFrames = 0L
    private var statsStallCount = 0
    private var statsStallTotalMs = 0L
    private var statsOpenStallSinceMs: Long? = null
    private val statsListener = object : AnalyticsListener {
        override fun onVideoDecoderInitialized(
            eventTime: AnalyticsListener.EventTime, decoderName: String,
            initializedTimestampMs: Long, initializationDurationMs: Long,
        ) { recordDecoder(decoderName) }

        @Deprecated("Media3 legacy callback")
        override fun onVideoDecoderInitialized(
            eventTime: AnalyticsListener.EventTime, decoderName: String, initializedTimestampMs: Long,
        ) { recordDecoder(decoderName) }

        private fun recordDecoder(decoderName: String) {
            statsDecoderName = decoderName
            val decoderInfo = runCatching {
                android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS)
                    .codecInfos.firstOrNull { it.name == decoderName }
            }.getOrNull()
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
                statsDecoderHardware = runCatching { decoderInfo?.isHardwareAccelerated }.getOrNull()
                statsDecoderSoftwareOnly = runCatching { decoderInfo?.isSoftwareOnly }.getOrNull()
            } else {
                statsDecoderHardware = null
                statsDecoderSoftwareOnly = null
            }
        }

        override fun onDroppedVideoFrames(eventTime: AnalyticsListener.EventTime, droppedFrames: Int, elapsedMs: Long) {
            statsDroppedFrames += droppedFrames.toLong()
        }

        override fun onPlaybackStateChanged(eventTime: AnalyticsListener.EventTime, state: Int) {
            val now = SystemClock.elapsedRealtime()
            if (state == Player.STATE_BUFFERING && exoPlayer.playWhenReady) {
                if (statsOpenStallSinceMs == null) {
                    statsOpenStallSinceMs = now
                    statsStallCount += 1
                }
            } else if (state == Player.STATE_READY) {
                val open = statsOpenStallSinceMs
                if (open != null) {
                    statsStallTotalMs += (now - open).coerceAtLeast(0L)
                    statsOpenStallSinceMs = null
                }
            }
        }
    }
    private val statsRunnable = object : Runnable {
        override fun run() {
            if (statsReleased) return
            val now = SystemClock.elapsedRealtime()
            val fmt = exoPlayer.videoFormat
            val resolution = if (fmt != null && fmt.width > 0 && fmt.height > 0) "${fmt.width}x${fmt.height}" else "取不到"
            val bitrate = if (fmt != null && fmt.bitrate > 0) "${fmt.bitrate}" else "取不到"
            val bufferedSec = String.format(Locale.US, "%.2f", (exoPlayer.bufferedPosition - exoPlayer.currentPosition).coerceAtLeast(0L) / 1000.0)
            val stallMs = statsStallTotalMs + (statsOpenStallSinceMs?.let { (now - it).coerceAtLeast(0L) } ?: 0L)
            val stallSec = String.format(Locale.US, "%.2f", stallMs / 1000.0)
            val speedStr = String.format(Locale.US, "%.2f", exoPlayer.playbackParameters.speed)
            val decoderFields = playStatsDecoderFields(statsDecoderName, statsDecoderHardware, statsDecoderSoftwareOnly, softwareDecoding)
            Log.i("ApuPlayStats", "speed=$speedStr bufferedSec=$bufferedSec stallCount=$statsStallCount stallSec=$stallSec droppedFrames=$statsDroppedFrames resolution=$resolution bitrate=$bitrate $decoderFields")
            statsHandler?.postDelayed(this, 10_000L)
        }
    }

    init {
        if (BuildConfig.DEBUG) {
            exoPlayer.addAnalyticsListener(statsListener)
            statsHandler?.postDelayed(statsRunnable, 10_000L)
        }
    }

    override val currentPosition: Long get() = exoPlayer.currentPosition
    override val duration: Long get() = exoPlayer.duration
    override val playbackState: Int get() = exoPlayer.playbackState
    override val isPlaying: Boolean get() = exoPlayer.isPlaying

    override fun setNetworkObserver(observer: TvNetworkObserver?) {
        networkObserver = observer
    }

    override fun prepare(url: String, hls: Boolean) {
        httpDataSourceFactory.beginAttempt(url, networkObserver)
        // 显式指定 MIME：/tv/<key>/play 的地址即使实际返回 MP4 也常以 .m3u8 结尾，
        // 不能依赖 URI 后缀让 Media3 自行猜测。
        val media = MediaItem.Builder().setUri(url)
            .setMimeType(if (hls) MimeTypes.APPLICATION_M3U8 else MimeTypes.APPLICATION_MP4)
        exoPlayer.setMediaItem(media.build())
        exoPlayer.prepare()
    }

    override fun setPlayWhenReady(playWhenReady: Boolean) {
        exoPlayer.playWhenReady = playWhenReady
    }

    override fun seekTo(positionMs: Long) { exoPlayer.seekTo(positionMs) }
    override fun setSpeed(speed: Float) {
        val clamped = speed.coerceIn(1f, 3f)
        speedLoadControl.updateSpeed(clamped)
        exoPlayer.setPlaybackSpeed(clamped)
    }
    override fun seekBack() { exoPlayer.seekBack() }
    override fun seekForward() { exoPlayer.seekForward() }
    override fun play() { exoPlayer.play() }
    override fun pause() { exoPlayer.pause() }
    override fun release() {
        statsReleased = true
        statsHandler?.removeCallbacks(statsRunnable)
        if (BuildConfig.DEBUG) exoPlayer.removeAnalyticsListener(statsListener)
        exoPlayer.release()
    }
    override fun addListener(listener: Player.Listener) { exoPlayer.addListener(listener) }

    override fun createView(context: Context): View {
        val view = LayoutInflater.from(context).inflate(R.layout.tv_player_view, null) as PlayerView
        view.useController = false
        view.isFocusable = false
        view.player = exoPlayer
        return view
    }
}

@androidx.media3.common.util.UnstableApi
internal val defaultTvPlayerFactory: (Context) -> TvPlayer = { ExoPlayback(it, false) }

/** 生产启动播放器；单元测试可替换为离线假播放器。 */
@androidx.media3.common.util.UnstableApi
internal var tvPlayerFactory: (Context) -> TvPlayer = defaultTvPlayerFactory

@androidx.media3.common.util.UnstableApi
internal val defaultTvPlayerFactoryWithMode: (Context, Boolean) -> TvPlayer = { context, software -> ExoPlayback(context, software) }

@androidx.media3.common.util.UnstableApi
internal var tvPlayerFactoryWithMode: (Context, Boolean) -> TvPlayer = defaultTvPlayerFactoryWithMode

/** 选择生产播放器；测试若替换了 tvPlayerFactory（不含解码模式），优先使用测试工厂。 */
@androidx.media3.common.util.UnstableApi
internal fun newTvPlayer(context: Context, softwareDecoding: Boolean): TvPlayer =
    if (tvPlayerFactory === defaultTvPlayerFactory) tvPlayerFactoryWithMode(context, softwareDecoding) else tvPlayerFactory(context)
