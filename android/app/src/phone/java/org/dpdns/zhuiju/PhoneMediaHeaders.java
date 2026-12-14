package org.dpdns.zhuiju;

import android.content.Context;
import android.webkit.WebSettings;
import java.net.HttpURLConnection;

/** 媒体请求头规则与 iOS MediaDownloader.mediaRequestHeaders 对齐：
 *  UA 优先用浏览器 UA（安卓取 WebView 默认 UA，保证与网页播放时一致），
 *  取不到才用兜底浏览器 UA；Referer 与播放一致（站点源）；Accept-Language zh-CN。 */
final class PhoneMediaHeaders {
    private PhoneMediaHeaders() { }

    static final String FALLBACK_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36";
    static final String REFERER = "https://zhuiju.dpdns.org/";

    static String userAgent(Context context) {
        try {
            String ua = WebSettings.getDefaultUserAgent(context);
            if (ua != null && ua.contains("Mozilla/")) return ua;
        } catch (Exception ignored) { /* 无 WebView 环境（单元测试）走兜底 */ }
        return FALLBACK_USER_AGENT;
    }

    static void apply(HttpURLConnection connection, String userAgent) {
        if (userAgent != null && !userAgent.isEmpty()) connection.setRequestProperty("User-Agent", userAgent);
        connection.setRequestProperty("Referer", REFERER);
        connection.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
    }
}
