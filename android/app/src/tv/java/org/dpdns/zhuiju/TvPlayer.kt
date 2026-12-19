package org.dpdns.zhuiju

import android.content.Context
import android.view.View
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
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

internal class ExoPlayback(context: Context) : TvPlayer {
    private val exoPlayer: ExoPlayer = ExoPlayer.Builder(context).build()

    override val currentPosition: Long get() = exoPlayer.currentPosition
    override val duration: Long get() = exoPlayer.duration
    override val playbackState: Int get() = exoPlayer.playbackState
    override val isPlaying: Boolean get() = exoPlayer.isPlaying

    override fun prepare(url: String, hls: Boolean) {
        val media = MediaItem.Builder().setUri(url)
        if (hls) media.setMimeType(MimeTypes.APPLICATION_M3U8)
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

    override fun createView(context: Context): View =
        PlayerView(context).apply {
            useController = false
            player = exoPlayer
        }
}

internal val defaultTvPlayerFactory: (Context) -> TvPlayer = { ExoPlayback(it) }

/** 生产启动播放器；单元测试可替换为离线假播放器。 */
internal var tvPlayerFactory: (Context) -> TvPlayer = defaultTvPlayerFactory
