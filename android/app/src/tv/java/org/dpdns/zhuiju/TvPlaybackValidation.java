package org.dpdns.zhuiju;

import org.json.JSONObject;
import java.net.URI;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class TvPlaybackValidation {
    private TvPlaybackValidation() { }

    public static void validate(JSONObject result, String showId, JSONObject episode) throws Exception {
        int idx = episode.optInt("idx", -1);
        if (idx < 0 || !showId.equals(result.optString("showId")) || result.optInt("idx", -1) != idx || !result.optBoolean("verified", false)) {
            throw new Exception("片源校验未通过，已停止播放；可重试本集或切换线路");
        }
        Matcher numbered = Pattern.compile("^第\\s*(\\d+)\\s*集$").matcher(episode.optString("label"));
        if (numbered.matches() && (!result.has("episodeNumber") || !numbered.group(1).replaceFirst("^0+(?!$)", "").equals(String.valueOf(result.optInt("episodeNumber", -1))))) {
            throw new Exception("片源集数与所选剧集不一致，已停止播放");
        }
        URI uri;
        try { uri = new URI(result.optString("url")); }
        catch (java.net.URISyntaxException error) { throw new Exception("片源地址格式错误"); }
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) {
            throw new Exception("片源地址无效或不安全，请换一条 HTTPS 线路");
        }
        String kind = result.optString("kind");
        if (!"mp4".equals(kind) && !"hls".equals(kind)) throw new Exception("不支持该片源格式，请切换线路");
    }
}
