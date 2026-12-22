package org.dpdns.zhuiju

import android.content.Context
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.IOException
import java.util.Collections

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvAccountTest {
    private data class Call(val path: String, val method: String, val body: JSONObject?, val token: String)

    private class FakeApi : TvApiClient(DEFAULT_BASE, "") {
        val calls: MutableList<Call> = Collections.synchronizedList(mutableListOf())
        var handler: (String, String, JSONObject?, String) -> JSONObject = { _, _, _, _ -> JSONObject() }
        override fun request(path: String, method: String, body: JSONObject?, token: String): JSONObject {
            calls.add(Call(path, method, body, token))
            return handler(path, method, body, token)
        }
    }

    private class MemoryStore(
        var token: String? = null,
        var user: String? = null,
    ) : TvTokenStore {
        override fun token(): String? = token
        override fun username(): String? = user
        override fun save(token: String, username: String) {
            this.token = token
            this.user = username
        }
        override fun clear() {
            token = null
            user = null
        }
    }

    private fun loginJson(token: String, username: String) =
        JSONObject("""{"object":"auth","token":"$token","user":{"id":"u1","username":"$username"}}""")

    private fun prefs() = RuntimeEnvironment.getApplication()
        .getSharedPreferences("tv-account-test-${System.nanoTime()}", Context.MODE_PRIVATE)

    @Test fun loginErrorMessageMaps401And429() {
        assertEquals("账号或密码不正确", TvAccountRules.loginErrorMessage(401, "srv"))
        assertEquals("账号或密码不正确", TvAccountRules.loginErrorMessage(401, ""))
        assertEquals("登录尝试过于频繁，请 15 分钟后再试", TvAccountRules.loginErrorMessage(429, "登录尝试过于频繁，请 15 分钟后再试"))
        assertTrue(TvAccountRules.loginErrorMessage(429, "").contains("过于频繁"))
        assertTrue(TvAccountRules.loginErrorMessage(429, "rate limited").contains("过于频繁"))
        assertEquals("服务器错误", TvAccountRules.loginErrorMessage(500, "服务器错误"))
        assertTrue(TvAccountRules.loginErrorMessage(0, "").contains("网络"))
    }

    @Test fun parseProgressItemsAndServerTimestamps() {
        val parsed = TvAccountRules.parseProgressItems(
            JSONObject(
                """{"object":"user-progress","items":[
                    {"showId":"av_1","idx":1,"position":185,"duration":2400,"updatedAt":"2026-12-21 15:00:00","title":"再世"},
                    {"showId":"","idx":0,"position":1}
                ]}"""
            )
        )
        assertEquals(1, parsed.size)
        val item = parsed.single()
        assertEquals("av_1", item.showId)
        assertEquals(1, item.idx)
        assertEquals(185_000L, item.positionMs)
        assertEquals(2_400_000L, item.durationMs)
        // SQLite datetime('now') 是 UTC 秒级时间串
        assertEquals(1_797_865_200_000L, item.updatedAtMs)
        assertEquals(1_797_865_200_000L, TvAccountRules.parseServerTimestamp("2026-12-21 15:00:00"))
        assertEquals(0L, TvAccountRules.parseServerTimestamp(null))
        assertEquals(0L, TvAccountRules.parseServerTimestamp("not-a-date"))
    }

    @Test fun resolveProgressTakesTheNewerOfLocalAndRemote() {
        val local = TvWatchRecord(
            "av_1", "再世", "", "默认", 0, "第1集", 60_000L, 600_000L, 1_000L,
        )
        val newerRemote = TvAccountProgress("av_1", 1, 185_000L, 2_400_000L, 5_000L)
        val remoteWins = TvAccountRules.resolveProgress(local, newerRemote)!!
        assertEquals(TvProgressSource.REMOTE, remoteWins.source)
        assertEquals(1, remoteWins.idx)
        assertEquals(185_000L, remoteWins.positionMs)

        val olderRemote = TvAccountProgress("av_1", 1, 185_000L, 2_400_000L, 500L)
        val localWins = TvAccountRules.resolveProgress(local, olderRemote)!!
        assertEquals(TvProgressSource.LOCAL, localWins.source)
        assertEquals(0, localWins.idx)
        assertEquals(60_000L, localWins.positionMs)

        val onlyRemote = TvAccountRules.resolveProgress(null, newerRemote)!!
        assertEquals(TvProgressSource.REMOTE, onlyRemote.source)
        val onlyLocal = TvAccountRules.resolveProgress(local, null)!!
        assertEquals(TvProgressSource.LOCAL, onlyLocal.source)
        assertNull(TvAccountRules.resolveProgress(null, null))
    }

    @Test fun continueLabelShowsEpisodeAndTime() {
        val detail = TvShowDetail(
            TvShow("av_1", "再世", "", "", "", "", ""),
            listOf(TvLine("默认", listOf(
                TvEpisode(0, "第1集", "https://e/0.m3u8"),
                TvEpisode(1, "第2集", "https://e/1.m3u8"),
            ))),
        )
        val resolved = TvResolvedProgress(TvProgressSource.REMOTE, 1, 185_000L, 2_400_000L, 5_000L)
        assertEquals("继续观看 第2集 03:05", TvAccountRules.continueLabel(detail, resolved))
        assertNull(TvAccountRules.continueLabel(detail, null))
    }

    @Test fun managerLoginStoresTokenAndUsernameButNeverPassword() {
        val store = MemoryStore()
        val api = FakeApi()
        api.handler = { _, _, _, _ -> loginJson("secret-token", "alice") }
        val manager = TvAccountManager(store, api)
        val user = manager.login("alice", "pw-should-not-persist")
        assertEquals("alice", user.username)
        assertTrue(manager.isLoggedIn())
        assertEquals("secret-token", manager.bearerToken())
        assertEquals("alice", manager.currentUser()?.username)
        assertEquals(1, api.calls.size)
        val call = api.calls[0]
        assertEquals("/api/auth/login", call.path)
        assertEquals("POST", call.method)
        assertEquals("", call.token)
        assertEquals("alice", call.body!!.getString("username"))
        assertEquals("pw-should-not-persist", call.body!!.getString("password"))
        assertFalse(store.token!!.contains("pw-should-not-persist"))
        assertFalse(store.user!!.contains("pw-should-not-persist"))
    }

    @Test fun managerMapsLogin401And429() {
        val api401 = FakeApi()
        api401.handler = { _, _, _, _ -> throw TvApiClient.ApiException(401, "账号或密码不正确", false) }
        try {
            TvAccountManager(MemoryStore(), api401).login("alice", "bad")
            fail("401 accepted")
        } catch (e: TvAuthException) {
            assertEquals("账号或密码不正确", e.message)
            assertEquals(401, e.status)
        }
        val api429 = FakeApi()
        api429.handler = { _, _, _, _ -> throw TvApiClient.ApiException(429, "登录尝试过于频繁，请 15 分钟后再试", false) }
        try {
            TvAccountManager(MemoryStore(), api429).login("alice", "pw")
            fail("429 accepted")
        } catch (e: TvAuthException) {
            assertEquals("登录尝试过于频繁，请 15 分钟后再试", e.message)
            assertEquals(429, e.status)
        }
        val apiDown = FakeApi()
        apiDown.handler = { _, _, _, _ -> throw IOException("offline") }
        try {
            TvAccountManager(MemoryStore(), apiDown).login("alice", "pw")
            fail("network accepted")
        } catch (e: TvAuthException) {
            assertTrue(e.message!!.contains("网络"))
        }
    }

    @Test fun managerRestoreSessionValidatesTokenAndClearsOn401() {
        val store = MemoryStore("stored-token", "alice")
        val api = FakeApi()
        api.handler = { path, method, _, token ->
            assertEquals("/api/auth/me", path)
            assertEquals("GET", method)
            assertEquals("stored-token", token)
            JSONObject("""{"object":"user","user":{"id":"u1","username":"alice"}}""")
        }
        val ok = TvAccountManager(store, api).restoreSession()
        assertEquals("alice", ok?.username)
        assertEquals("stored-token", store.token)

        val expiredStore = MemoryStore("expired-token", "alice")
        val expiredApi = FakeApi()
        expiredApi.handler = { _, _, _, _ -> throw TvApiClient.ApiException(401, "登录已失效，请重新登录", false) }
        val cleared = TvAccountManager(expiredStore, expiredApi).restoreSession()
        assertNull(cleared)
        assertNull(expiredStore.token)
        assertNull(expiredStore.user)
        assertFalse(TvAccountManager(expiredStore, expiredApi).isLoggedIn())

        val offlineStore = MemoryStore("still-token", "alice")
        val offlineApi = FakeApi()
        offlineApi.handler = { _, _, _, _ -> throw IOException("offline") }
        val offline = TvAccountManager(offlineStore, offlineApi).restoreSession()
        assertEquals("alice", offline?.username)
        assertEquals("still-token", offlineStore.token)
    }

    @Test fun managerLogoutCallsEndpointAndClearsLocalTokenEvenOnFailure() {
        val store = MemoryStore("tok-1", "alice")
        val api = FakeApi()
        api.handler = { _, _, _, _ -> JSONObject().put("ok", true) }
        val manager = TvAccountManager(store, api)
        manager.logout()
        assertEquals(1, api.calls.size)
        assertEquals("/api/auth/logout", api.calls[0].path)
        assertEquals("POST", api.calls[0].method)
        assertEquals("tok-1", api.calls[0].token)
        assertNull(store.token)
        assertNull(store.user)
        assertFalse(manager.isLoggedIn())

        val failingStore = MemoryStore("tok-2", "alice")
        val failingApi = FakeApi()
        failingApi.handler = { _, _, _, _ -> throw IOException("offline") }
        TvAccountManager(failingStore, failingApi).logout()
        assertNull(failingStore.token)
    }

    @Test fun managerFetchesProgressForShowWithBearerAndClearsOn401() {
        val store = MemoryStore("tok-1", "alice")
        val api = FakeApi()
        api.handler = { path, method, _, token ->
            assertTrue(path.startsWith("/api/user/progress?show="))
            assertEquals("GET", method)
            assertEquals("tok-1", token)
            JSONObject("""{"object":"user-progress","items":[{"showId":"av_1","idx":1,"position":185,"duration":2400,"updatedAt":"2026-12-21 15:00:00"}]}""")
        }
        val item = TvAccountManager(store, api).fetchProgress("av_1")
        assertNotNull(item)
        assertEquals(1, item!!.idx)
        assertEquals(185_000L, item.positionMs)

        val expiredStore = MemoryStore("tok-exp", "alice")
        val expiredApi = FakeApi()
        expiredApi.handler = { _, _, _, _ -> throw TvApiClient.ApiException(401, "请先登录", false) }
        val expiredManager = TvAccountManager(expiredStore, expiredApi)
        var invalidationCount = 0
        expiredManager.setSessionInvalidatedListener { invalidationCount++ }
        assertNull(expiredManager.fetchProgress("av_1"))
        assertNull(expiredStore.token)
        assertEquals("progress 401 must notify UI to clear account state", 1, invalidationCount)
    }

    @Test fun uploadUsesExistingProgressEndpointAndFailureReportsError() {
        val store = MemoryStore("tok-upload", "alice")
        val api = FakeApi()
        api.handler = { _, _, _, _ -> JSONObject().put("ok", true) }
        val manager = TvAccountManager(store, api)
        val snapshot = TvProgress.Snapshot("av_1", 1, 185_000L, 2_400_000L, "tok-upload")
        manager.uploadSnapshot(snapshot) { fail("unexpected error: $it") }
        val deadline = System.currentTimeMillis() + 3_000L
        while (api.calls.isEmpty() && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertEquals(1, api.calls.size)
        val call = api.calls[0]
        assertEquals("/api/user/progress", call.path)
        assertEquals("PUT", call.method)
        assertEquals("tok-upload", call.token)
        assertEquals("av_1", call.body!!.getString("showId"))
        assertEquals(1, call.body!!.getInt("idx"))
        assertEquals(185L, call.body!!.getLong("position"))

        val failingStore = MemoryStore("tok-fail", "alice")
        val failingApi = FakeApi()
        failingApi.handler = { _, _, _, _ -> throw TvApiClient.ApiException(401, "请先登录", false) }
        val errors = Collections.synchronizedList(mutableListOf<Exception>())
        TvAccountManager(failingStore, failingApi).uploadSnapshot(
            TvProgress.Snapshot("av_1", 1, 1_000L, 2_000L, "tok-fail"),
        ) { errors.add(it) }
        val failDeadline = System.currentTimeMillis() + 3_000L
        while (errors.isEmpty() && System.currentTimeMillis() < failDeadline) Thread.sleep(10)
        assertTrue(errors.isNotEmpty())
        assertNull("401 upload clears expired token", failingStore.token)
    }

    @Test fun loggedOutManagerMakesNoAccountRequests() {
        val api = FakeApi()
        api.handler = { _, _, _, _ -> fail("no request expected"); JSONObject() }
        val manager = TvAccountManager(MemoryStore(), api)
        assertFalse(manager.isLoggedIn())
        assertNull(manager.bearerToken())
        assertNull(manager.restoreSession())
        assertNull(manager.fetchProgress("av_1"))
        manager.uploadSnapshot(TvProgress.Snapshot("av_1", 0, 5_000L, 60_000L, "no-token")) { }
        manager.logout()
        Thread.sleep(100)
        assertTrue("unexpected calls: ${api.calls}", api.calls.isEmpty())
    }

    @Test fun encryptedStoreRoundTripsAndClearsToken() {
        val prefs = prefs()
        val store = TvEncryptedTokenStore(prefs)
        store.save("very-secret-token", "alice")
        assertEquals("very-secret-token", store.token())
        assertEquals("alice", store.username())
        val raw = prefs.all.values.joinToString("|") { it.toString() }
        assertTrue("token should be stored with encryption marker, raw=$raw", raw.contains("enc:") || raw.contains("plain:"))
        if (raw.contains("enc:")) assertFalse(raw.contains("very-secret-token"))
        assertFalse(raw.contains("pw-never-store"))
        // 新实例（模拟重启）也能读回
        assertEquals("very-secret-token", TvEncryptedTokenStore(prefs).token())
        store.clear()
        assertNull(TvEncryptedTokenStore(prefs).token())
        assertNull(TvEncryptedTokenStore(prefs).username())
    }
}
