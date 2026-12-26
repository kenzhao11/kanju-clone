package org.dpdns.zhuiju

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.net.URLEncoder
import java.security.KeyStore
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class TvAccountUser(val username: String)

internal data class TvAccountProgress(
    val showId: String,
    val idx: Int,
    val positionMs: Long,
    val durationMs: Long,
    val updatedAtMs: Long,
    val title: String = "",
    val poster: String = "",
)

internal enum class TvProgressSource { LOCAL, REMOTE }

internal data class TvResolvedProgress(
    val source: TvProgressSource,
    val idx: Int,
    val positionMs: Long,
    val durationMs: Long,
    val updatedAtMs: Long,
)

internal class TvAuthException(
    val status: Int,
    override val message: String,
    val network: Boolean = false,
    cause: Throwable? = null,
) : Exception(message, cause)

/** 账号登录、进度解析与断点取新的纯规则；不依赖 Android UI。 */
internal object TvAccountRules {
    fun loginErrorMessage(status: Int, backend: String): String = when {
        status == 401 && backend == "无法连接账号服务" -> "无法连接账号服务"
        status == 401 -> "账号或密码不正确"
        status == 429 -> if (backend.contains("频繁")) backend else "登录尝试过于频繁，请稍后再试"
        status == 0 -> "网络连接失败，请检查网络后重试"
        else -> backend.ifBlank { "登录失败（$status）" }
    }

    fun parseUser(json: JSONObject): TvAccountUser? {
        val user = json.optJSONObject("user") ?: json
        val name = user.optString("username").trim()
        if (name.isEmpty()) return null
        return TvAccountUser(name)
    }

    /** 解析 SQLite datetime('now')（UTC 秒级）或 ISO 时间串为毫秒时间戳。 */
    fun parseServerTimestamp(raw: Any?): Long {
        if (raw == null || raw == JSONObject.NULL) return 0L
        if (raw is Number) {
            val value = raw.toLong()
            return if (value > 100_000_000_000L) value else value * 1000L
        }
        val text = raw.toString().trim()
        if (text.isEmpty()) return 0L
        text.toLongOrNull()?.let { value ->
            return if (value > 100_000_000_000L) value else value * 1000L
        }
        val patterns = listOf(
            "yyyy-MM-dd HH:mm:ss",
            "yyyy-MM-dd HH:mm:ss.SSS",
            "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
            "yyyy-MM-dd'T'HH:mm:ssXXX",
            "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
        )
        for (pattern in patterns) {
            try {
                val format = SimpleDateFormat(pattern, Locale.US)
                format.timeZone = TimeZone.getTimeZone("UTC")
                val parsed = format.parse(text)
                if (parsed != null) return parsed.time
            } catch (_: Exception) { }
        }
        return 0L
    }

    fun parseProgressItems(json: JSONObject): List<TvAccountProgress> {
        val arr = json.optJSONArray("items") ?: return emptyList()
        val out = ArrayList<TvAccountProgress>()
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val showId = item.optString("showId").trim()
            val idx = item.optInt("idx", -1)
            val position = item.optDouble("position", -1.0)
            if (showId.isEmpty() || idx < 0 || position.isNaN() || position < 0) continue
            val duration = if (item.isNull("duration")) 0.0 else item.optDouble("duration", 0.0)
            out.add(
                TvAccountProgress(
                    showId = showId,
                    idx = idx,
                    positionMs = (position * 1000.0).toLong(),
                    durationMs = if (duration.isFinite() && duration > 0) (duration * 1000.0).toLong() else 0L,
                    updatedAtMs = parseServerTimestamp(item.opt("updatedAt")),
                    title = item.optString("title").trim(),
                    poster = item.optString("poster").trim(),
                )
            )
        }
        return out
    }

    /** 本地与账号进度比较，取更新时间较新的一条；时间相同或缺失时保留本地。 */
    fun resolveProgress(local: TvWatchRecord?, remote: TvAccountProgress?): TvResolvedProgress? {
        if (local == null && remote == null) return null
        if (local == null) {
            val r = remote!!
            return TvResolvedProgress(TvProgressSource.REMOTE, r.idx, r.positionMs, r.durationMs, r.updatedAtMs)
        }
        if (remote == null) {
            return TvResolvedProgress(TvProgressSource.LOCAL, local.episodeIndex, local.positionMs, local.durationMs, local.updatedAt)
        }
        return if (remote.updatedAtMs > 0L && remote.updatedAtMs > local.updatedAt) {
            TvResolvedProgress(TvProgressSource.REMOTE, remote.idx, remote.positionMs, remote.durationMs, remote.updatedAtMs)
        } else {
            TvResolvedProgress(TvProgressSource.LOCAL, local.episodeIndex, local.positionMs, local.durationMs, local.updatedAt)
        }
    }

    fun episodeLabel(detail: TvShowDetail?, idx: Int): String =
        detail?.lines.orEmpty().flatMap { it.episodes }.firstOrNull { it.index == idx }?.label ?: "第${idx + 1}集"

    fun continueLabel(detail: TvShowDetail?, resolved: TvResolvedProgress?): String? {
        if (resolved == null) return null
        return "继续观看 ${episodeLabel(detail, resolved.idx)} ${formatTime(resolved.positionMs)}"
    }
}

internal interface TvAccountService {
    fun isLoggedIn(): Boolean
    fun currentUser(): TvAccountUser?
    fun bearerToken(): String?
    /** 启动校验：401 静默清 token；其他失败保留缓存状态。 */
    fun restoreSession(): TvAccountUser?
    @Throws(TvAuthException::class)
    fun login(username: String, password: String): TvAccountUser
    fun logout()
    fun fetchProgress(showId: String): TvAccountProgress?
    fun uploadSnapshot(snapshot: TvProgress.Snapshot, onError: (Exception) -> Unit)
    /** 账号请求收到 401 时通知 UI 静默回到未登录状态。 */
    fun setSessionInvalidatedListener(listener: () -> Unit) { }
}

internal interface TvTokenStore {
    fun token(): String?
    fun username(): String?
    fun save(token: String, username: String)
    fun clear()
}

internal class TvAccountManager(
    private val store: TvTokenStore,
    private val api: TvApiClient = TvApiClient(TvApiClient.DEFAULT_BASE, BuildConfig.TVBOX_KEY),
    private val apiProvider: (() -> TvApiClient)? = null,
) : TvAccountService {
    @Volatile private var sessionInvalidatedListener: () -> Unit = { }

    constructor(prefs: SharedPreferences) : this(TvEncryptedTokenStore(prefs))
    constructor(prefs: SharedPreferences, apiProvider: () -> TvApiClient) : this(TvEncryptedTokenStore(prefs), apiProvider = apiProvider)

    private fun client(): TvApiClient = apiProvider?.invoke() ?: api

    override fun setSessionInvalidatedListener(listener: () -> Unit) {
        sessionInvalidatedListener = listener
    }

    private fun invalidateSession() {
        store.clear()
        sessionInvalidatedListener()
    }

    override fun isLoggedIn(): Boolean = !store.token().isNullOrBlank()

    override fun currentUser(): TvAccountUser? {
        if (!isLoggedIn()) return null
        val name = store.username().orEmpty()
        return TvAccountUser(name)
    }

    override fun bearerToken(): String? = store.token()?.takeIf { it.isNotBlank() }

    override fun restoreSession(): TvAccountUser? {
        val token = bearerToken() ?: return null
        return try {
            val json = client().request("/api/auth/me", "GET", null, token)
            val name = TvAccountRules.parseUser(json)?.username?.takeIf { it.isNotBlank() }
                ?: store.username()
                ?: ""
            store.save(token, name)
            TvAccountUser(name)
        } catch (e: TvApiClient.ApiException) {
            if (e.status == 401) {
                invalidateSession()
                null
            } else {
                store.username()?.let { TvAccountUser(it) }
            }
        } catch (_: Exception) {
            store.username()?.let { TvAccountUser(it) }
        }
    }

    override fun login(username: String, password: String): TvAccountUser {
        val name = username.trim()
        if (name.isEmpty() || password.isEmpty()) {
            throw TvAuthException(400, "请输入账号和密码")
        }
        val body = JSONObject().put("username", name).put("password", password)
        return try {
            val json = client().request("/api/auth/login", "POST", body, "")
            val token = json.optString("token").trim()
            if (token.isEmpty()) throw TvAuthException(500, "登录响应缺少凭证")
            val user = TvAccountRules.parseUser(json)?.username?.takeIf { it.isNotBlank() } ?: name
            store.save(token, user)
            TvAccountUser(user)
        } catch (e: TvApiClient.ApiException) {
            throw TvAuthException(e.status, TvAccountRules.loginErrorMessage(e.status, e.message.orEmpty()))
        } catch (e: TvAuthException) {
            throw e
        } catch (e: Exception) {
            throw TvAuthException(0, TvAccountRules.loginErrorMessage(0, ""), network = true, cause = e)
        }
    }

    override fun logout() {
        val token = bearerToken()
        if (token != null) {
            try { client().request("/api/auth/logout", "POST", JSONObject(), token) } catch (_: Exception) { }
        }
        store.clear()
    }

    override fun fetchProgress(showId: String): TvAccountProgress? {
        if (showId.isBlank()) return null
        val token = bearerToken() ?: return null
        val encoded = URLEncoder.encode(showId, "UTF-8").replace("+", "%20")
        return try {
            val json = client().request("/api/user/progress?show=$encoded", "GET", null, token)
            val items = TvAccountRules.parseProgressItems(json)
            items.firstOrNull { it.showId == showId } ?: items.firstOrNull()
        } catch (e: TvApiClient.ApiException) {
            if (e.status == 401) invalidateSession()
            null
        } catch (_: Exception) {
            null
        }
    }

    override fun uploadSnapshot(snapshot: TvProgress.Snapshot, onError: (Exception) -> Unit) {
        if (snapshot.token.isBlank() || bearerToken() == null) return
        launchProgressSave(api, snapshot) { error ->
            if (error is TvApiClient.ApiException && error.status == 401) invalidateSession()
            onError(error)
        }
    }
}

/** token 存放在 App 私有 SharedPreferences；优先用 Android Keystore AES-GCM 加密，不可用时退回私有明文存储。密码永不保存。 */
internal class TvEncryptedTokenStore(private val prefs: SharedPreferences) : TvTokenStore {
    @Volatile private var cachedToken: String? = null
    @Volatile private var loadedToken: Boolean = false

    override fun token(): String? {
        if (loadedToken) return cachedToken
        synchronized(this) {
            if (loadedToken) return cachedToken
            val raw = prefs.getString(KEY_TOKEN, null)
            val decoded = when {
                raw == null -> null
                raw.startsWith(PREFIX_ENC) -> try {
                    TvTokenCrypto.decrypt(raw.removePrefix(PREFIX_ENC))
                } catch (_: Exception) { null }
                raw.startsWith(PREFIX_PLAIN) -> raw.removePrefix(PREFIX_PLAIN)
                else -> raw
            }?.takeIf { it.isNotBlank() }
            cachedToken = decoded
            loadedToken = true
            return decoded
        }
    }

    override fun username(): String? = prefs.getString(KEY_USERNAME, null)?.takeIf { it.isNotBlank() }

    override fun save(token: String, username: String) {
        val editor = prefs.edit().putString(KEY_USERNAME, username)
        try {
            editor.putString(KEY_TOKEN, PREFIX_ENC + TvTokenCrypto.encrypt(token)).apply()
        } catch (_: Exception) {
            // Keystore 不可用的环境（部分模拟器/单测）退回 App 私有存储，仍不保存密码。
            editor.putString(KEY_TOKEN, PREFIX_PLAIN + token).apply()
        }
        cachedToken = token
        loadedToken = true
    }

    override fun clear() {
        prefs.edit().remove(KEY_TOKEN).remove(KEY_USERNAME).apply()
        cachedToken = null
        loadedToken = true
    }

    companion object {
        const val KEY_TOKEN = "accountToken"
        const val KEY_USERNAME = "accountUsername"
        private const val PREFIX_ENC = "enc:"
        private const val PREFIX_PLAIN = "plain:"
    }
}

internal object TvTokenCrypto {
    private const val ALIAS = "zhuiju_tv_account_token"
    private const val KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val IV_LENGTH = 12

    private fun key(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (keyStore.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ciphertext, Base64.NO_WRAP)
    }

    fun decrypt(value: String): String {
        val parts = value.split(":", limit = 2)
        if (parts.size != 2) throw IllegalArgumentException("bad token payload")
        val iv = Base64.decode(parts[0], Base64.NO_WRAP)
        val ciphertext = Base64.decode(parts[1], Base64.NO_WRAP)
        if (iv.size != IV_LENGTH) throw IllegalArgumentException("bad iv")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
        return String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    }
}

internal fun SharedPreferences.toTvAccountService(): TvAccountService = TvAccountManager(this)

internal fun android.content.Context.tvAccountPrefs(): SharedPreferences =
    getSharedPreferences("TvComposeActivity", Context.MODE_PRIVATE)
