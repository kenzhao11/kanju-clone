package org.dpdns.zhuiju

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/** 已修改：TV 进度上报独立于界面生命周期，避免退出时取消最后一次保存。 */
internal val tvProgressScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

/**
 * 已修改：TV 播放进度上报，与 Worker 既有 `/api/user/progress` 契约一致：
 * PUT JSON `{showId, idx, position, duration?}`（秒），Bearer token。
 */
internal object TvProgress {
    const val SYNC_INTERVAL_MS = 30_000L
    const val MAX_POSITION_SECONDS = 86_400L

    data class Snapshot(
        val showId: String,
        val idx: Int,
        val positionMs: Long,
        val durationMs: Long,
        val token: String,
    )

    fun body(showId: String, idx: Int, positionMs: Long, durationMs: Long): JSONObject? {
        if (showId.isBlank() || idx < 0) return null
        val position = (positionMs / 1000).coerceAtLeast(0L)
        if (position > MAX_POSITION_SECONDS) return null
        val body = JSONObject().put("showId", showId).put("idx", idx).put("position", position)
        val duration = durationMs / 1000
        if (duration in 1..MAX_POSITION_SECONDS) body.put("duration", duration)
        return body
    }

    fun body(snapshot: Snapshot): JSONObject? =
        body(snapshot.showId, snapshot.idx, snapshot.positionMs, snapshot.durationMs)

    /** 上报一次；返回是否发送了请求。网络异常抛给调用方决定提示。 */
    @Throws(Exception::class)
    fun save(client: TvApiClient, snapshot: Snapshot): Boolean {
        if (snapshot.token.isBlank()) return false
        val payload = body(snapshot) ?: return false
        client.request("/api/user/progress", "PUT", payload, snapshot.token)
        return true
    }

    /** 周期性上报循环；snapshot 返回 null（未登录、不在播放）时结束。 */
    suspend fun syncLoop(
        intervalMs: Long,
        snapshot: () -> Snapshot?,
        save: suspend (Snapshot) -> Unit,
    ) {
        while (true) {
            delay(intervalMs)
            val current = snapshot() ?: return
            save(current)
        }
    }
}

/** 发起一次后台保存，不阻塞 UI，也不随界面销毁取消。 */
internal fun launchProgressSave(client: TvApiClient, snapshot: TvProgress.Snapshot, onError: (Exception) -> Unit) {
    tvProgressScope.launch {
        try {
            TvProgress.save(client, snapshot)
        } catch (e: Exception) {
            onError(e)
        }
    }
}
