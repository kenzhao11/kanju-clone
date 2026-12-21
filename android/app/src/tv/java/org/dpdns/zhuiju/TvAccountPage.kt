package org.dpdns.zhuiju

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

internal enum class AccountField { USERNAME, PASSWORD }

/** 登录页不可变快照；密码仅存在于内存本次输入中，不落盘、不持有播放器。 */
internal data class AccountUiState(
    val user: TvAccountUser? = null,
    val username: String = "",
    val password: String = "",
    val activeField: AccountField = AccountField.USERNAME,
    val shift: Boolean = false,
    val loading: Boolean = false,
    val error: String = "",
)

internal sealed interface AccountAction {
    data class Append(val text: String) : AccountAction
    data object Backspace : AccountAction
    data object ClearField : AccountAction
    data class SelectField(val field: AccountField) : AccountAction
    data object ToggleShift : AccountAction
    data object Submit : AccountAction
    data object Logout : AccountAction
}

@Composable
internal fun AccountPage(
    state: AccountUiState,
    onAction: (AccountAction) -> Unit,
    usernameFocus: FocusRequester,
    passwordFocus: FocusRequester,
    loginFocus: FocusRequester,
) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = TvHboTheme.SpaceXl, vertical = TvHboTheme.SpaceLg),
        verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm),
    ) {
        Text("登录账号", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle)
        val loggedInUser = state.user
        if (loggedInUser != null) {
            Spacer(Modifier.height(TvHboTheme.SpaceSm))
            Text("当前账号：${loggedInUser.username}", color = TvHboTheme.TextPrimary, style = TvHboTheme.Body,
                modifier = Modifier.testTag("account-username"))
            Text("已登录，播放进度会同步到网页和手机。", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall)
            if (state.error.isNotBlank()) Text(state.error, color = TvHboTheme.Accent, style = TvHboTheme.MetaSmall)
            Spacer(Modifier.height(TvHboTheme.SpaceSm))
            HboFocusButton(
                if (state.loading) "正在退出…" else "退出登录",
                Modifier.widthIn(min = 180.dp).testTag("account-logout"),
                HboButtonStyle.Secondary,
            ) { onAction(AccountAction.Logout) }
            return@Column
        }
        Text("使用遥控器选择输入框，再用下方键盘输入账号和密码。密码始终遮挡显示。", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceMd)) {
            AccountFieldBox(
                label = "账号",
                display = state.username.ifBlank { "未输入" },
                active = state.activeField == AccountField.USERNAME,
                modifier = Modifier.weight(1f).focusRequester(usernameFocus).testTag("account-username-field"),
            ) { onAction(AccountAction.SelectField(AccountField.USERNAME)) }
            AccountFieldBox(
                label = "密码",
                display = if (state.password.isEmpty()) "未输入" else "•".repeat(state.password.length),
                active = state.activeField == AccountField.PASSWORD,
                modifier = Modifier.weight(1f).focusRequester(passwordFocus).testTag("account-password-field"),
            ) { onAction(AccountAction.SelectField(AccountField.PASSWORD)) }
        }
        if (state.error.isNotBlank()) {
            Text(state.error, color = TvHboTheme.Accent, style = TvHboTheme.MetaSmall, modifier = Modifier.testTag("account-error"))
        }
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
            val rows = listOf("1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm")
            rows.forEachIndexed { rowIndex, keys ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
                    keys.forEach { raw ->
                        val key = raw.toString()
                        val shifted = state.shift && raw.isLetter()
                        val label = if (shifted) key.uppercase() else key
                        val effective = if (shifted) label else key
                        var modifier = Modifier.weight(1f).height(TvHboTheme.SearchKeyHeight).testTag("account-key-$key")
                        if (rowIndex == 0 && raw == '1') modifier = modifier.focusRequester(loginFocus)
                        HboFocusButton(
                            label, modifier, HboButtonStyle.Key, compact = true,
                            textStyle = TvHboTheme.SearchKey,
                            contentPadding = PaddingValues(horizontal = TvHboTheme.SpaceXxs, vertical = TvHboTheme.SpaceXxs),
                        ) { onAction(AccountAction.Append(effective)) }
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
                HboFocusButton(
                    if (state.shift) "小写" else "大写",
                    Modifier.weight(1.3f).height(TvHboTheme.SearchKeyHeight).testTag("account-key-shift"),
                    HboButtonStyle.Key, compact = true, textStyle = TvHboTheme.SearchKeySmall,
                ) { onAction(AccountAction.ToggleShift) }
                listOf("_", "-", ".", "@").forEach { symbol ->
                    HboFocusButton(
                        symbol,
                        Modifier.weight(1f).height(TvHboTheme.SearchKeyHeight).testTag("account-key-$symbol"),
                        HboButtonStyle.Key, compact = true, textStyle = TvHboTheme.SearchKey,
                    ) { onAction(AccountAction.Append(symbol)) }
                }
                HboFocusButton(
                    "⌫",
                    Modifier.weight(1.2f).height(TvHboTheme.SearchKeyHeight).testTag("account-key-backspace"),
                    HboButtonStyle.Key, compact = true, textStyle = TvHboTheme.SearchKeySmall,
                ) { onAction(AccountAction.Backspace) }
                HboFocusButton(
                    "清空",
                    Modifier.weight(1.4f).height(TvHboTheme.SearchKeyHeight).testTag("account-key-clear"),
                    HboButtonStyle.Key, compact = true, textStyle = TvHboTheme.SearchKeySmall,
                ) { onAction(AccountAction.ClearField) }
            }
            HboFocusButton(
                if (state.loading) "登录中…" else "登录",
                Modifier.fillMaxWidth().height(TvHboTheme.SearchKeyHeight + TvHboTheme.SpaceXxs).testTag("account-submit"),
                HboButtonStyle.Primary, compact = true, textStyle = TvHboTheme.ButtonCompact,
            ) { onAction(AccountAction.Submit) }
        }
    }
}

@Composable
private fun AccountFieldBox(
    label: String,
    display: String,
    active: Boolean,
    modifier: Modifier,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(TvHboTheme.RadiusMd)
    Row(
        modifier
            .height(64.dp)
            .background(TvHboTheme.SurfaceElevated, shape)
            .border(if (active) TvHboTheme.BorderFocus else TvHboTheme.BorderThin,
                if (active) TvHboTheme.TextPrimary else TvHboTheme.Outline, shape)
            .focusable()
            .semantics { this.selected = active }
            .clickable(onClick = onClick)
            .padding(horizontal = TvHboTheme.SpaceMd),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm),
    ) {
        Text(label, color = TvHboTheme.TextSecondary, style = TvHboTheme.Meta)
        Text(display, color = if (display == "未输入") TvHboTheme.TextTertiary else TvHboTheme.TextPrimary,
            style = TvHboTheme.Body, fontWeight = FontWeight.Medium)
    }
}
