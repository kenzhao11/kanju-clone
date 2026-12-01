package org.dpdns.zhuiju;

import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

public class TvApiClient {
    public static final String DEFAULT_BASE = "https://kanju-api.kenzhao123.workers.dev";
    private final String base;
    private final String siteCookie;

    public static class ApiException extends Exception {
        public final int status;
        public final boolean siteAccessRequired;
        ApiException(int status, String message, boolean siteAccessRequired) {
            super(message);
            this.status = status;
            this.siteAccessRequired = siteAccessRequired;
        }
    }

    public TvApiClient(String base, String siteCookie) {
        this.base = normalizeBase(base);
        this.siteCookie = siteCookie == null ? "" : siteCookie;
    }

    public static String normalizeBase(String value) {
        try {
            URI uri = new URI(value.trim());
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
                    || uri.getQuery() != null || uri.getFragment() != null || (uri.getPort() != -1 && uri.getPort() != 443)
                    || (!uri.getPath().isEmpty() && !"/".equals(uri.getPath()))) {
                throw new IllegalArgumentException("请输入 HTTPS 服务地址，不含路径、账号或查询参数");
            }
            return "https://" + uri.getHost().toLowerCase(java.util.Locale.ROOT);
        } catch (java.net.URISyntaxException error) { throw new IllegalArgumentException("服务地址格式错误"); }
    }

    protected HttpURLConnection connect(String path) throws Exception {
        if (!path.startsWith("/") || path.startsWith("//")) throw new IllegalArgumentException("接口路径错误");
        HttpURLConnection connection = (HttpURLConnection) new URL(base + path).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(12000);
        connection.setReadTimeout(path.startsWith("/api/play?") ? 65000 : 25000);
        connection.setRequestProperty("Accept", "application/json");
        connection.setRequestProperty("User-Agent", "ZhuijuTV/0.1.2");
        if (!siteCookie.isEmpty()) connection.setRequestProperty("Cookie", siteCookie);
        return connection;
    }

    private String readResponse(HttpURLConnection connection, int status) throws Exception {
        InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
        if (stream == null) return "";
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (InputStream input = stream) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (bytes.size() + count > 8 * 1024 * 1024) throw new Exception("服务响应过大，请检查服务地址");
                bytes.write(buffer, 0, count);
            }
        }
        return bytes.toString("UTF-8");
    }

    public JSONObject request(String path, String method, JSONObject body, String token) throws Exception {
        HttpURLConnection connection = connect(path);
        try {
            connection.setRequestMethod(method);
            if (token != null && !token.isEmpty()) connection.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                try (OutputStream out = connection.getOutputStream()) { out.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
            }
            int status = connection.getResponseCode();
            if (status >= 300 && status < 400) throw new ApiException(status, "服务返回跳转，请检查网络设置或网站访问密码", true);
            String raw = readResponse(connection, status);
            JSONObject result;
            try { result = new JSONObject(raw); }
            catch (org.json.JSONException error) { throw new ApiException(status, "服务未返回影视数据，请检查网络或网站访问密码", true); }
            if (status >= 400 || result.has("error")) {
                String detail = result.optString("error", "请求失败（" + status + "）");
                boolean gate = status == 401 && "unauthorized".equals(detail);
                throw new ApiException(status, gate ? "需要先在网络设置输入网站访问密码" : detail, gate);
            }
            return result;
        } finally { connection.disconnect(); }
    }

    public String unlockSite(String password) throws Exception {
        HttpURLConnection connection = connect("/__login");
        try {
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=utf-8");
            String body = "password=" + URLEncoder.encode(password, "UTF-8") + "&next=%2F";
            try (OutputStream out = connection.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
            int status = connection.getResponseCode();
            if (status == 302) {
                for (java.util.Map.Entry<String, java.util.List<String>> header : connection.getHeaderFields().entrySet()) {
                    if (header.getKey() != null && "set-cookie".equalsIgnoreCase(header.getKey())) {
                        for (String cookie : header.getValue()) {
                            String pair = cookie.split(";", 2)[0];
                            if (pair.startsWith("zj_auth=") && pair.length() > 8) return pair;
                        }
                    }
                }
            }
            throw new ApiException(status, status == 429 ? "访问尝试过多，请稍后重试" : "网站访问验证失败，请检查访问密码", true);
        } finally { connection.disconnect(); }
    }
}
