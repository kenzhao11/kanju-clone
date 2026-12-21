package org.dpdns.zhuiju

import androidx.compose.foundation.ScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

internal class FocusRevealEntry(
    val keys: List<String>,
    val reveal: suspend (String) -> Unit,
)

internal class FocusRevealRegistry {
    private val entries = mutableListOf<FocusRevealEntry>()
    fun register(entry: FocusRevealEntry) { entries.add(entry) }
    fun unregister(entry: FocusRevealEntry) { entries.remove(entry) }
    suspend fun reveal(key: String): Boolean {
        val entry = entries.firstOrNull { key in it.keys } ?: return false
        entry.reveal(key)
        return true
    }
}

@Composable
internal fun RegisterFocusReveal(registry: FocusRevealRegistry, keys: List<String>, reveal: suspend (String) -> Unit) {
    val latestReveal by rememberUpdatedState(reveal)
    DisposableEffect(registry, keys) {
        val entry = FocusRevealEntry(keys) { key -> latestReveal(key) }
        registry.register(entry)
        onDispose { registry.unregister(entry) }
    }
}

internal suspend fun retryFocusRequest(attempts: Int = 30, delayMs: Long = 25L, request: () -> Boolean): Boolean {
    repeat(attempts) {
        val granted = try {
            request()
        } catch (_: Exception) {
            false
        }
        if (granted) return true
        delay(delayMs)
    }
    return false
}

internal suspend fun FocusRequester.requestFocusWithRetry(attempts: Int = 30, delayMs: Long = 25L): Boolean =
    retryFocusRequest(attempts, delayMs) { requestFocus() }

/** 集中管理卡片/线路焦点请求器、返回焦点恢复与滚动露出。 */
internal class FocusCoordinator {
    private val requesters = mutableMapOf<String, FocusRequester>()
    val revealRegistry = FocusRevealRegistry()

    fun registerHeroRequester(key: String, requester: FocusRequester) {
        requesters[key] = requester
    }

    fun requesterFor(key: String): FocusRequester = requesters.getOrPut(key) { FocusRequester() }

    fun lineRequesterFor(name: String): FocusRequester = requesterFor("line-option:$name")

    fun requester(key: String): FocusRequester? = requesters[key]

    /** 详情返回：等目标列表/卡片注册并滚进视口后请求焦点，离开目标页立即停止。 */
    suspend fun restoreFocus(key: String, isStillOnPage: () -> Boolean, attempts: Int = 120): Boolean {
        var revealed = false
        repeat(attempts) {
            if (!isStillOnPage()) return false
            if (!revealed) {
                revealed = try { revealRegistry.reveal(key) } catch (_: Exception) { false }
            }
            if (revealed) {
                val req = requesters[key]
                if (req != null && req.requestFocusWithRetry()) return true
            }
            delay(25)
        }
        return false
    }

    suspend fun requestSearchKeyboard(requester: FocusRequester, attempts: Int = 40): Boolean =
        retryFocusRequest(attempts) { requester.requestFocus() }
}

/** 未裁剪的 root 坐标矩形：boundsInRoot 会被视口裁剪，滚动计算必须用 positionInRoot + size。 */
internal fun LayoutCoordinates.fullBoundsInRoot(): androidx.compose.ui.geometry.Rect {
    val p = positionInRoot()
    return androidx.compose.ui.geometry.Rect(p.x, p.y, p.x + size.width, p.y + size.height)
}

@Composable
internal fun rememberRowFocus(
    choose: (TvShow) -> Unit,
    rowBounds: () -> androidx.compose.ui.geometry.Rect,
    viewport: () -> androidx.compose.ui.geometry.Rect,
    scrollState: ScrollState,
    margin: Float = -1f,
): (TvShow) -> Unit {
    val latestChoose by rememberUpdatedState(choose)
    val latestRowBounds by rememberUpdatedState(rowBounds)
    val latestViewport by rememberUpdatedState(viewport)
    val marginPx = if (margin >= 0f) margin else with(LocalDensity.current) { 56.dp.toPx() }
    var revealTick by remember { mutableIntStateOf(0) }
    LaunchedEffect(revealTick) {
        if (revealTick == 0) return@LaunchedEffect
        // 等 Compose 焦点系统默认 bringIntoView 完成（它会取消并发滚动），再把整行滚进视口。
        delay(80)
        try {
            val b = latestRowBounds()
            val vp = latestViewport()
            if (vp.height > 0f && b.height > 0f) {
                val bottomOverflow = b.bottom - vp.bottom
                val topOverflow = vp.top - b.top
                if (bottomOverflow > 0f) {
                    scrollState.animateScrollTo((scrollState.value + bottomOverflow + marginPx).toInt())
                } else if (topOverflow > 0f) {
                    scrollState.animateScrollTo((scrollState.value - topOverflow - marginPx).toInt().coerceAtLeast(0))
                }
            }
        } catch (_: Exception) { }
    }
    return remember(choose) {
        { show: TvShow ->
            latestChoose(show)
            revealTick += 1
        }
    }
}
