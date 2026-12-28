package org.dpdns.zhuiju

import android.net.Uri
import android.os.SystemClock
import androidx.media3.common.C
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

/** 播放器网络事件回调：第一段（/play 首个响应头）与最终媒体地址，供两段计时和 MP4 兜底使用。 */
internal interface TvNetworkObserver {
    fun onPlayResponseHeaders(statusCode: Int, atMs: Long)
    fun onFinalMediaUrl(url: String)
}

/**
 * TV 0.1.18：在同一请求里手动跟随重定向的 HttpDataSource。
 * - 发出 /play 请求后，收到第一个响应头（302/301/... 或 200）立即回调 onPlayResponseHeaders，
 *   不在计时上额外请求一次 /play；随后继续用同一请求跟随重定向拿最终媒体流。
 * - 记录最终媒体地址（重定向后的 200 地址）回调 onFinalMediaUrl，供「.m3u8 实为 MP4」同线路兜底复用，不再请求 /play。
 */
@androidx.media3.common.util.UnstableApi
internal class PlaybackHttpDataSource(
    private val factory: PlaybackHttpDataSourceFactory,
) : BaseDataSource(true) {
    private var dataSpec: DataSpec? = null
    private var connection: HttpURLConnection? = null
    private var inputStream: InputStream? = null
    private var opened = false
    private var uri: Uri? = null
    private var responseCode = 0
    private var responseHeaders: Map<String, List<String>> = emptyMap()
    private var bytesToRead = C.LENGTH_UNSET.toLong()
    private var bytesRead = 0L

    override fun getUri(): Uri? = uri

    override fun getResponseHeaders(): Map<String, List<String>> = responseHeaders

    override fun open(dataSpec: DataSpec): Long {
        this.dataSpec = dataSpec
        transferInitializing(dataSpec)
        val initialUrl = dataSpec.uri.toString()
        val isInitialPlay = factory.beginRequestIfPlayUrl(initialUrl)
        var currentUrl = initialUrl
        var redirects = 0
        var headersNotified = false
        try {
            while (true) {
                val url = URL(currentUrl)
                val conn = url.openConnection() as HttpURLConnection
                conn.instanceFollowRedirects = false
                conn.useCaches = false
                conn.connectTimeout = factory.connectTimeoutMs
                conn.readTimeout = factory.readTimeoutMs
                conn.requestMethod = dataSpec.getHttpMethodString()
                conn.setRequestProperty("User-Agent", factory.userAgent)
                conn.setRequestProperty("Accept-Encoding", "identity")
                for ((k, v) in dataSpec.httpRequestHeaders) conn.setRequestProperty(k, v)
                if (dataSpec.position != 0L || dataSpec.length != C.LENGTH_UNSET.toLong()) {
                    val end = if (dataSpec.length != C.LENGTH_UNSET.toLong()) (dataSpec.position + dataSpec.length - 1).toString() else ""
                    conn.setRequestProperty("Range", "bytes=${dataSpec.position}-$end")
                }
                if (dataSpec.httpBody != null) {
                    conn.doOutput = true
                    conn.outputStream.use { it.write(dataSpec.httpBody) }
                }
                connection = conn
                val code = conn.responseCode // 阻塞到收到响应头
                val headers = conn.headerFields ?: emptyMap()
                if (isInitialPlay && !headersNotified && code in 200..399) {
                    headersNotified = true
                    factory.notifyPlayResponseHeadersOnce(code, SystemClock.uptimeMillis())
                }
                if (code in 300..399 && code != 304) {
                    val location = conn.getHeaderField("Location")
                    if (location.isNullOrBlank()) throw HttpDataSource.HttpDataSourceException("Response code $code without Location", dataSpec, HttpDataSource.HttpDataSourceException.TYPE_OPEN)
                    if (++redirects > 5) throw HttpDataSource.HttpDataSourceException("Too many redirects", dataSpec, HttpDataSource.HttpDataSourceException.TYPE_OPEN)
                    val next = URL(url, location)
                    if (!factory.allowCrossProtocolRedirects && next.protocol != url.protocol) {
                        throw HttpDataSource.HttpDataSourceException("Cross-protocol redirects are not allowed", dataSpec, HttpDataSource.HttpDataSourceException.TYPE_OPEN)
                    }
                    conn.disconnect()
                    currentUrl = next.toString()
                    continue
                }
                responseCode = code
                responseHeaders = headers
                uri = Uri.parse(currentUrl)
                if (code < 200 || code >= 300) {
                    val message = conn.responseMessage ?: ""
                    val body = runCatching { conn.errorStream?.use { it.readBytes() } }.getOrNull()
                    conn.disconnect()
                    connection = null
                    throw HttpDataSource.InvalidResponseCodeException(code, message, null, headers, dataSpec, body ?: ByteArray(0))
                }
                val stream = conn.inputStream
                if (code == 200 && dataSpec.position != 0L) skipFully(stream, dataSpec.position, dataSpec)
                inputStream = stream
                val contentLength = conn.getHeaderField("Content-Length")?.trim()?.toLongOrNull() ?: -1L
                bytesToRead = when {
                    dataSpec.length != C.LENGTH_UNSET.toLong() -> dataSpec.length
                    contentLength != -1L -> (if (code == 200) contentLength - dataSpec.position else contentLength).coerceAtLeast(0L)
                    else -> C.LENGTH_UNSET.toLong()
                }
                bytesRead = 0L
                opened = true
                transferStarted(dataSpec)
                if (isInitialPlay) factory.notifyFinalMediaUrl(currentUrl)
                return bytesToRead
            }
        } catch (e: IOException) {
            connection?.disconnect()
            connection = null
            if (e is HttpDataSource.HttpDataSourceException) throw e
            throw HttpDataSource.HttpDataSourceException.createForIOException(e, dataSpec, HttpDataSource.HttpDataSourceException.TYPE_OPEN)
        }
    }

    private fun skipFully(stream: InputStream, amount: Long, dataSpec: DataSpec) {
        var remaining = amount
        val buffer = ByteArray(4096)
        while (remaining > 0) {
            val read = stream.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
            if (read == -1) throw HttpDataSource.HttpDataSourceException.createForIOException(IOException("EOF skipping $amount bytes"), dataSpec, HttpDataSource.HttpDataSourceException.TYPE_OPEN)
            remaining -= read
        }
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        val remaining = bytesToRead
        if (remaining == 0L) return C.RESULT_END_OF_INPUT
        val toRead = if (remaining == C.LENGTH_UNSET.toLong()) length else minOf(length.toLong(), remaining).toInt()
        val stream = inputStream ?: return C.RESULT_END_OF_INPUT
        val read = try {
            stream.read(buffer, offset, toRead)
        } catch (e: IOException) {
            throw HttpDataSource.HttpDataSourceException.createForIOException(e, dataSpec!!, HttpDataSource.HttpDataSourceException.TYPE_READ)
        }
        if (read == -1) return C.RESULT_END_OF_INPUT
        if (bytesToRead != C.LENGTH_UNSET.toLong()) bytesToRead -= read
        bytesRead += read
        bytesTransferred(read)
        return read
    }

    override fun close() {
        try {
            inputStream?.close()
        } catch (_: IOException) {
        } finally {
            inputStream = null
            connection?.disconnect()
            connection = null
            if (opened) {
                opened = false
                transferEnded()
            }
        }
    }
}

/** 每次播放尝试创建一个工厂；beginAttempt 重置「首次 /play 响应头」状态与回调。 */
@androidx.media3.common.util.UnstableApi
internal class PlaybackHttpDataSourceFactory(
    val userAgent: String,
    val connectTimeoutMs: Int = 15_000,
    val readTimeoutMs: Int = 25_000,
    val allowCrossProtocolRedirects: Boolean = false,
) : DataSource.Factory {
    @Volatile private var playUrl: String? = null
    @Volatile private var observer: TvNetworkObserver? = null
    private val initialNotified = AtomicBoolean(false)

    fun beginAttempt(url: String, observer: TvNetworkObserver?) {
        playUrl = url
        this.observer = observer
        initialNotified.set(false)
    }

    fun beginRequestIfPlayUrl(url: String): Boolean {
        val target = playUrl ?: return false
        return url == target
    }

    /** 同一个请求第一次真正收到响应头时通知一次（open 重试不会重复通知）。 */
    fun notifyPlayResponseHeadersOnce(statusCode: Int, atMs: Long) {
        if (initialNotified.compareAndSet(false, true)) observer?.onPlayResponseHeaders(statusCode, atMs)
    }

    fun notifyFinalMediaUrl(url: String) {
        observer?.onFinalMediaUrl(url)
    }

    override fun createDataSource(): DataSource = PlaybackHttpDataSource(this)
}
