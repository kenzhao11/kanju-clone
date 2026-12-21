package org.dpdns.zhuiju

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException
import java.util.Collections

/** 离线假账号服务：不发起真实网络请求，记录登录/进度同步调用。 */
internal class FakeTvAccount : TvAccountService {
    @Volatile var user: TvAccountUser? = null
    @Volatile var token: String? = null
    @Volatile var loginError: TvAuthException? = null
    @Volatile var restoreValid: Boolean = true
    @Volatile var failUploads: Boolean = false
    @Volatile var uploadError: Exception = IOException("offline")
    @Volatile var fetchError: Exception? = null
    @Volatile var remoteProgress: TvAccountProgress? = null
    var loginCalls = 0
    var logoutCalls = 0
    var restoreCalls = 0
    var requestCount = 0
    val fetchCalls: MutableList<String> = Collections.synchronizedList(mutableListOf())
    val uploads: MutableList<TvProgress.Snapshot> = Collections.synchronizedList(mutableListOf())
    val loginPasswords: MutableList<String> = Collections.synchronizedList(mutableListOf())

    fun startLoggedIn(username: String = "alice", storedToken: String = "token-1") {
        user = TvAccountUser(username)
        token = storedToken
    }

    override fun isLoggedIn(): Boolean = !token.isNullOrBlank() && user != null

    override fun currentUser(): TvAccountUser? = if (isLoggedIn()) user else null

    override fun bearerToken(): String? = if (isLoggedIn()) token else null

    override fun restoreSession(): TvAccountUser? {
        restoreCalls += 1
        if (token.isNullOrBlank()) return null
        requestCount += 1
        if (!restoreValid) {
            token = null
            user = null
            return null
        }
        return user
    }

    override fun login(username: String, password: String): TvAccountUser {
        loginCalls += 1
        requestCount += 1
        loginPasswords.add(password)
        loginError?.let { throw it }
        val logged = TvAccountUser(username.trim())
        user = logged
        token = "token-login"
        return logged
    }

    override fun logout() {
        logoutCalls += 1
        if (token != null) requestCount += 1
        token = null
        user = null
    }

    override fun fetchProgress(showId: String): TvAccountProgress? {
        fetchCalls.add(showId)
        if (!isLoggedIn()) return null
        requestCount += 1
        fetchError?.let { throw it }
        return remoteProgress?.takeIf { it.showId == showId }
    }

    override fun uploadSnapshot(snapshot: TvProgress.Snapshot, onError: (Exception) -> Unit) {
        if (!isLoggedIn()) return
        requestCount += 1
        uploads.add(snapshot)
        if (failUploads) onError(uploadError)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvAccountUiTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private lateinit var data: FakeTvData
    private lateinit var player: FakeTvPlayer
    private lateinit var account: FakeTvAccount

    @Before fun setUp() {
        data = FakeTvData()
        player = FakeTvPlayer()
        account = FakeTvAccount()
        tvPlayerFactory = { player }
    }

    @After fun tearDown() {
        tvPlayerFactory = defaultTvPlayerFactory
        tvPlayerFactoryWithMode = defaultTvPlayerFactoryWithMode
    }

    private fun openHome(syncIntervalMs: Long = 5_000L, accountSyncIntervalMs: Long = TvProgress.SYNC_INTERVAL_MS) {
        rule.setContent {
            TvApp(data, syncIntervalMs, Long.MAX_VALUE, account = account, accountSyncIntervalMs = accountSyncIntervalMs)
        }
        rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription("三体").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
    }

    private fun typeKeys(text: String) {
        for (ch in text) {
            val key = when (ch) {
                in 'A'..'Z' -> "shift" to ch.lowercaseChar().toString()
                else -> null to ch.toString()
            }
            if (key.first == "shift") rule.onNodeWithTag("account-key-shift").performClick()
            rule.onNodeWithTag("account-key-${key.second}").performClick()
            if (key.first == "shift") rule.onNodeWithTag("account-key-shift").performClick()
        }
        rule.waitForIdle()
    }

    private fun openAccountPage() {
        rule.onNodeWithTag("nav-登录账号").performClick()
        rule.waitForIdle()
    }

    private fun login(username: String, password: String) {
        openAccountPage()
        rule.onNodeWithTag("account-username-field").performClick()
        typeKeys(username)
        rule.onNodeWithTag("account-password-field").performClick()
        typeKeys(password)
        rule.onNodeWithTag("account-submit").performClick()
        rule.waitForIdle()
    }

    @Test fun loginSuccessShowsUsernameMasksPasswordAndLogsOut() {
        openHome()
        assertTrue(account.restoreCalls == 0)
        login("alice", "pw123")
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("account-username").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(1, account.loginCalls)
        assertEquals("alice", account.currentUser()?.username)
        rule.onNodeWithTag("account-username").assertIsDisplayed()
        assertTrue(rule.onAllNodesWithText("alice", substring = true).fetchSemanticsNodes().isNotEmpty())
        assertEquals(1, rule.onAllNodesWithTag("account-logout").fetchSemanticsNodes().size)
        rule.onNodeWithTag("account-logout").performClick()
        rule.waitForIdle()
        assertEquals(1, account.logoutCalls)
        assertFalse(account.isLoggedIn())
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("account-submit").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun loginPageNeverRendersPlainPassword() {
        openHome()
        login("alice", "pw123")
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("account-username").fetchSemanticsNodes().isNotEmpty() }
        // 登录后密码字段已清空；重新打开登录页输入时也只显示遮挡圆点。
        account.token = null
        account.user = null
        rule.onNodeWithTag("nav-首页").performClick()
        rule.waitForIdle()
        openAccountPage()
        rule.onNodeWithTag("account-password-field").performClick()
        typeKeys("secret99")
        assertTrue(rule.onAllNodesWithText("secret99", substring = true).fetchSemanticsNodes().isEmpty())
        assertTrue(rule.onAllNodesWithText("••••••••", substring = true).fetchSemanticsNodes().isNotEmpty())
    }

    @Test fun login401ShowsIncorrectCredentials() {
        account.loginError = TvAuthException(401, "账号或密码不正确")
        openHome()
        login("alice", "bad")
        rule.waitUntil(5_000) { rule.onAllNodesWithText("账号或密码不正确").fetchSemanticsNodes().isNotEmpty() }
        assertFalse(account.isLoggedIn())
    }

    @Test fun login429ShowsRateLimitMessageFromBackend() {
        account.loginError = TvAuthException(429, "登录尝试过于频繁，请 15 分钟后再试")
        openHome()
        login("alice", "pw")
        rule.waitUntil(5_000) { rule.onAllNodesWithText("登录尝试过于频繁，请 15 分钟后再试").fetchSemanticsNodes().isNotEmpty() }
        assertFalse(account.isLoggedIn())
    }

    @Test fun loginNetworkFailureShowsHint() {
        account.loginError = TvAuthException(0, "网络连接失败，请检查网络后重试", network = true)
        openHome()
        login("alice", "pw")
        rule.waitUntil(5_000) { rule.onAllNodesWithText("网络连接失败，请检查网络后重试").fetchSemanticsNodes().isNotEmpty() }
        assertFalse(account.isLoggedIn())
    }

    @Test fun expiredTokenIsClearedSilentlyOnStartup() {
        account.startLoggedIn("alice", "expired-token")
        account.restoreValid = false
        openHome()
        rule.waitUntil(5_000) { account.restoreCalls == 1 }
        rule.waitForIdle()
        assertNull(account.currentUser())
        assertTrue(rule.onAllNodesWithText("登录已失效", substring = true).fetchSemanticsNodes().isEmpty())
        openAccountPage()
        rule.onNodeWithTag("account-submit").assertExists()
    }

    @Test fun loggedOutSessionMakesNoAccountRequests() {
        openHome()
        openAccountPage()
        rule.waitForIdle()
        rule.onNodeWithText("登录").assertExists()
        assertEquals(0, account.restoreCalls)
        assertEquals(0, account.requestCount)
        assertTrue(account.fetchCalls.isEmpty())
        assertTrue(account.uploads.isEmpty())
    }

    @Test fun accountUiStateIsImmutableWithoutPlayer() {
        assertFalse(AccountUiState::class.java.declaredFields.any { it.type == TvPlayer::class.java })
        val state = AccountUiState(username = "alice", password = "raw", error = "e")
        val copy = state.copy(password = "")
        assertEquals("raw", state.password)
        assertEquals("", copy.password)
        assertEquals("alice", copy.username)
    }
}
