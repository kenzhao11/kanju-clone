package org.dpdns.zhuiju

import android.content.Context
import android.view.LayoutInflater
import android.view.View
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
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
}

@androidx.media3.common.util.UnstableApi
internal class ExoPlayback(context: Context, softwareDecoding: Boolean = false) : TvPlayer {
    private val httpDataSourceFactory = DefaultHttpDataSource.Factory()
        .setConnectTimeoutMs(15_000)
        .setReadTimeoutMs(25_000)
        .setAllowCrossProtocolRedirects(false)
        .setUserAgent("ZhuijuTV/0.2.0")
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
    private val exoPlayer: ExoPlayer = ExoPlayer.Builder(context, renderersFactory)
        .setMediaSourceFactory(
            DefaultMediaSourceFactory(context)
                .setDataSourceFactory(httpDataSourceFactory)
                .setLoadErrorHandlingPolicy(loadErrorPolicy)
        )
        .build()

    override val currentPosition: Long get() = exoPlayer.currentPosition
    override val duration: Long get() = exoPlayer.duration
    override val playbackState: Int get() = exoPlayer.playbackState
    override val isPlaying: Boolean get() = exoPlayer.isPlaying

    override fun prepare(url: String, hls: Boolean) {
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
    override fun setSpeed(speed: Float) { exoPlayer.setPlaybackSpeed(speed.coerceIn(1f, 3f)) }
    override fun seekBack() { exoPlayer.seekBack() }
    override fun seekForward() { exoPlayer.seekForward() }
    override fun play() { exoPlayer.play() }
    override fun pause() { exoPlayer.pause() }
    override fun release() { exoPlayer.release() }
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
