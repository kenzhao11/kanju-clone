package org.dpdns.zhuiju;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 投屏用的局域网 HTTP 服务：只暴露当前这一个文件/这一条片源，路径带随机 token。
 * - 本地文件（含旧 HLS 包目录）：支持 Range，电视拖进度靠它；
 * - 在线 m3u8：本机先拉清单、把分片/密钥全改写到本机代理再给电视，请求统一带上
 *   播放同款请求头（UA/Referer），电视不用处理签名与 Referer；
 * - 在线 mp4：同样经本机转发并透传 Range。
 * 退出投屏即 stop()，端口随之关闭，不留服务。
 */
final class CastHttpServer {
    private enum Mode { LOCAL_FILE, LOCAL_PACKAGE, REMOTE_PLAYLIST, REMOTE_FILE }

    private final Mode mode;
    private final File file;          // LOCAL_FILE 的单个文件 / LOCAL_PACKAGE 的 index.m3u8（目录取其父）
    private final String remoteUrl;   // REMOTE_* 的真实片源
    private final Map<String, String> headers;
    private final String token;
    private ServerSocket socket;
    private Thread acceptThread;
    private volatile boolean running;

    private CastHttpServer(Mode mode, File file, String remoteUrl, Map<String, String> headers) {
        this.mode = mode;
        this.file = file;
        this.remoteUrl = remoteUrl;
        this.headers = headers == null ? new LinkedHashMap<>() : new LinkedHashMap<>(headers);
        byte[] random = new byte[24];
        new SecureRandom().nextBytes(random);
        StringBuilder sb = new StringBuilder();
        for (byte b : random) sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        this.token = sb.toString();
    }

    static CastHttpServer forLocalFile(File file) {
        return new CastHttpServer(Mode.LOCAL_FILE, file, null, null);
    }

    /** 旧 HLS 离线包（目录里有 index.m3u8 与分片）：只放行包目录直下的文件。 */
    static CastHttpServer forLocalPackage(File playlistFile) {
        return new CastHttpServer(Mode.LOCAL_PACKAGE, playlistFile, null, null);
    }

    static CastHttpServer forRemotePlaylist(String playlistUrl, Map<String, String> headers) {
        return new CastHttpServer(Mode.REMOTE_PLAYLIST, null, playlistUrl, headers);
    }

    static CastHttpServer forRemoteFile(String fileUrl, Map<String, String> headers) {
        return new CastHttpServer(Mode.REMOTE_FILE, null, fileUrl, headers);
    }

    synchronized void start() throws IOException {
        if (running) return;
        socket = new ServerSocket();
        socket.setReuseAddress(true);
        socket.bind(new InetSocketAddress(0));
        running = true;
        acceptThread = new Thread(this::acceptLoop, "cast-http-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    synchronized void stop() {
        running = false;
        if (socket != null) {
            try { socket.close(); } catch (IOException ignored) { }
            socket = null;
        }
        if (acceptThread != null) {
            acceptThread.interrupt();
            acceptThread = null;
        }
    }

    int port() {
        return socket == null ? -1 : socket.getLocalPort();
    }

    String token() {
        return token;
    }

    boolean isRunning() {
        return running;
    }

    static String encodeSegment(String value) {
        try {
            return URLEncoder.encode(value == null ? "" : value, StandardCharsets.UTF_8.name())
                    .replace("+", "%20");
        } catch (Exception e) {
            return "";
        }
    }

    static String decodeSegment(String value) {
        try {
            return URLDecoder.decode(value == null ? "" : value, StandardCharsets.UTF_8.name());
        } catch (Exception e) {
            return "";
        }
    }

    String urlForHost(String host, String name) {
        return "http://" + host + ":" + port() + "/cast/" + token + "/" + encodeSegment(name);
    }

    String loopbackUrl(String name) {
        return urlForHost("127.0.0.1", name);
    }

    /** 给电视的完整播放地址（host 为手机局域网 IP）。 */
    String playbackUrl(String lanHost) {
        switch (mode) {
            case LOCAL_FILE:
                return urlForHost(lanHost, file.getName());
            case LOCAL_PACKAGE:
                return urlForHost(lanHost, "index.m3u8");
            case REMOTE_PLAYLIST:
                return urlForHost(lanHost, "index.m3u8");
            case REMOTE_FILE:
                return urlForHost(lanHost, remoteName());
            default:
                return urlForHost(lanHost, "file");
        }
    }

    private String remoteName() {
        try {
            String path = new URL(remoteUrl).getPath();
            String name = path == null ? "" : path.substring(path.lastIndexOf('/') + 1);
            return name.isEmpty() ? "video.mp4" : decodeSegment(name);
        } catch (Exception e) {
            return "video.mp4";
        }
    }

    /** 代理子资源地址前缀（电视从这里取分片/密钥/子清单）。 */
    String proxyBaseFor(String host) {
        return "http://" + host + ":" + port() + "/cast/" + token + "/p/";
    }

    private void acceptLoop() {
        while (running) {
            Socket client;
            try {
                client = socket.accept();
            } catch (IOException closed) {
                return;
            }
            Thread worker = new Thread(() -> serveConnection(client), "cast-http-client");
            worker.setDaemon(true);
            worker.start();
        }
    }

    private void serveConnection(Socket client) {
        try (Socket socket = client) {
            socket.setSoTimeout(30000);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream());
            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) { writeStatus(socket, 400, "Bad Request"); return; }
            String method = parts[0].toUpperCase(Locale.ROOT);
            String rawPath = parts[1];
            Map<String, String> requestHeaders = new LinkedHashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) requestHeaders.put(line.substring(0, colon).trim().toLowerCase(Locale.ROOT),
                        line.substring(colon + 1).trim());
            }
            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                writeStatus(socket, 405, "Method Not Allowed");
                return;
            }
            handle(method, rawPath, requestHeaders, socket);
        } catch (IOException ignored) {
            // 电视断连是常态，不记录地址细节。
        }
    }

    private void handle(String method, String rawPath, Map<String, String> requestHeaders, Socket socket)
            throws IOException {
        String host = requestHeaders.get("host"); if (host == null || host.isEmpty()) host = "127.0.0.1";
        int colon = host.lastIndexOf(':');
        if (colon > 0) host = host.substring(0, colon);
        String path = rawPath;
        int q = path.indexOf('?');
        if (q >= 0) path = path.substring(0, q);
        // /cast/{token}/{rest…}
        String prefix = "/cast/";
        if (!path.startsWith(prefix)) { writeStatus(socket, 404, "Not Found"); return; }
        String after = path.substring(prefix.length());
        int slash = after.indexOf('/');
        if (slash < 0) { writeStatus(socket, 404, "Not Found"); return; }
        String givenToken = after.substring(0, slash);
        if (!token.equals(givenToken)) { writeStatus(socket, 403, "Forbidden"); return; }
        String rest = after.substring(slash + 1);
        OutputStream out = new BufferedOutputStream(socket.getOutputStream());
        switch (mode) {
            case LOCAL_FILE: {
                String name = decodeSegment(rest);
                // rest 必须正是当前文件名这一段：别的同目录文件、穿越、缺少 token 都拒。
                if (rest.contains("/") || !name.equals(file.getName())) {
                    writeStatus(socket, 404, "Not Found");
                    return;
                }
                serveLocalFile(file, method, requestHeaders.get("range"), out);
                return;
            }
            case LOCAL_PACKAGE: {
                String name = decodeSegment(rest);
                if (rest.contains("/") || name.isEmpty() || name.contains("..") || name.contains("/") || name.contains("\\")) {
                    writeStatus(socket, 404, "Not Found");
                    return;
                }
                File dir = file.getParentFile();
                File target = new File(dir, name);
                // 只放行包目录直下的普通文件（index.m3u8 与它的分片/密钥）。
                if (dir == null || target.getParentFile() == null
                        || !dir.getCanonicalPath().equals(target.getCanonicalFile().getParent())) {
                    writeStatus(socket, 404, "Not Found");
                    return;
                }
                if (!target.isFile()) { writeStatus(socket, 404, "Not Found"); return; }
                serveLocalFile(target, method, requestHeaders.get("range"), out);
                return;
            }
            case REMOTE_PLAYLIST: {
                if (rest.startsWith("p/")) {
                    String encoded = rest.substring(2);
                    String target = decodeSegment(encoded);
                    if (!isHttpUrl(target)) { writeStatus(socket, 403, "Forbidden"); return; }
                    proxyRemote(target, method, requestHeaders.get("range"), out, true);
                    return;
                }
                String name = decodeSegment(rest);
                if (!"index.m3u8".equals(name)) { writeStatus(socket, 404, "Not Found"); return; }
                serveRemotePlaylist(method, host, out);
                return;
            }
            case REMOTE_FILE: {
                // 远程直链只认本机给出的文件名这一段，其余路径不暴露。
                String name = decodeSegment(rest);
                if (rest.contains("/") || !name.equals(remoteName())) {
                    writeStatus(socket, 404, "Not Found");
                    return;
                }
                proxyRemote(remoteUrl, method, requestHeaders.get("range"), out, false);
                return;
            }
            default:
                writeStatus(socket, 404, "Not Found");
        }
    }

    private static boolean isHttpUrl(String value) {
        if (value == null || value.isEmpty()) return false;
        try {
            URL url = new URL(value);
            return "http".equalsIgnoreCase(url.getProtocol()) || "https".equalsIgnoreCase(url.getProtocol());
        } catch (Exception e) {
            return false;
        }
    }

    private void serveRemotePlaylist(String method, String host, OutputStream out) throws IOException {
        HttpURLConnection connection = openRemote(remoteUrl, null);
        int status = connection.getResponseCode();
        if (status < 200 || status >= 300) {
            connection.disconnect();
            writeStatus(new SocketHolder(out), 502, "Bad Gateway");
            return;
        }
        String playlist = new String(DlnaClient.readAll(connection.getInputStream(), 4 * 1024 * 1024),
                StandardCharsets.UTF_8);
        connection.disconnect();
        String rewritten = rewritePlaylist(playlist, remoteUrl, proxyBaseFor(host));
        byte[] body = rewritten.getBytes(StandardCharsets.UTF_8);
        writeHead(out, 200, "OK", "application/x-mpegURL", body.length, null, null);
        if (!"HEAD".equals(method)) {
            out.write(body);
            out.flush();
        }
    }

    // writeStatus 需要 Socket；这里用持有 OutputStream 的小适配避免多开一个 Socket。
    private static final class SocketHolder extends Socket {
        private final OutputStream out;
        SocketHolder(OutputStream out) { this.out = out; }
        @Override public OutputStream getOutputStream() { return out; }
    }

    private void proxyRemote(String target, String method, String range, OutputStream out, boolean isProxySegment)
            throws IOException {
        HttpURLConnection connection = openRemote(target, range);
        int status = connection.getResponseCode();
        InputStream in = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
        String contentType = connection.getHeaderField("Content-Type");
        String contentRange = connection.getHeaderField("Content-Range");
        long length = parseContentLength(connection.getHeaderField("Content-Length"));
        writeHead(out, status, reasonPhrase(status),
                contentType != null && !contentType.isEmpty() ? contentType : mimeFor(target),
                length, range != null && status == 206 ? contentRange : contentRange, null);
        if (!"HEAD".equals(method) && in != null) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            out.flush();
        }
        if (in != null) in.close();
        connection.disconnect();
    }

    private HttpURLConnection openRemote(String target, String range) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(target).openConnection();
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(30000);
        connection.setInstanceFollowRedirects(true);
        for (Map.Entry<String, String> header : headers.entrySet()) {
            connection.setRequestProperty(header.getKey(), header.getValue());
        }
        if (range != null && !range.isEmpty()) connection.setRequestProperty("Range", range);
        return connection;
    }

    private void serveLocalFile(File target, String method, String range, OutputStream out) throws IOException {
        long length = target.length();
        long start = 0;
        long end = length - 1;
        boolean partial = false;
        if (range != null && range.startsWith("bytes=")) {
            String spec = range.substring("bytes=".length()).trim();
            int dash = spec.indexOf('-');
            if (dash >= 0) {
                String head = spec.substring(0, dash).trim();
                String tail = spec.substring(dash + 1).trim();
                // 只处理单个区间；多区间按第一个处理（电视拖进度足够用）。
                int comma = tail.indexOf(',');
                if (comma >= 0) tail = tail.substring(0, comma);
                comma = head.indexOf(',');
                if (comma >= 0) head = head.substring(0, comma);
                try {
                    if (head.isEmpty()) {
                        long suffix = Long.parseLong(tail);
                        if (suffix <= 0) throw new NumberFormatException("suffix");
                        start = Math.max(0, length - suffix);
                        end = length - 1;
                    } else {
                        start = Long.parseLong(head);
                        end = tail.isEmpty() ? length - 1 : Math.min(length - 1, Long.parseLong(tail));
                    }
                } catch (NumberFormatException bad) {
                    writeStatus(new SocketHolder(out), 416, "Range Not Satisfiable", "bytes */" + length);
                    return;
                }
                if (start >= length || start < 0 || end < start) {
                    writeStatus(new SocketHolder(out), 416, "Range Not Satisfiable", "bytes */" + length);
                    return;
                }
                partial = true;
            }
        }
        long count = Math.max(0, end - start + 1);
        writeHead(out, partial ? 206 : 200, partial ? "Partial Content" : "OK",
                mimeFor(target.getName()), count, partial ? "bytes " + start + "-" + end + "/" + length : null, null);
        if ("HEAD".equals(method)) { out.flush(); return; }
        try (FileInputStream in = new FileInputStream(target)) {
            skipFully(in, start);
            byte[] buf = new byte[65536];
            long remaining = count;
            while (remaining > 0) {
                int n = in.read(buf, 0, (int) Math.min(buf.length, remaining));
                if (n < 0) break;
                out.write(buf, 0, n);
                remaining -= n;
            }
            out.flush();
        }
    }

    private static void skipFully(InputStream in, long skip) throws IOException {
        long remaining = skip;
        while (remaining > 0) {
            long skipped = in.skip(remaining);
            if (skipped <= 0) {
                if (in.read() < 0) return;
                skipped = 1;
            }
            remaining -= skipped;
        }
    }

    private void writeStatus(Socket socket, int code, String reason) throws IOException {
        writeStatus(socket, code, reason, null);
    }

    private void writeStatus(Socket socket, int code, String reason, String contentRange) throws IOException {
        OutputStream out = new BufferedOutputStream(socket.getOutputStream());
        writeHead(out, code, reason, "text/plain", 0, contentRange, null);
        out.flush();
    }

    private void writeHead(OutputStream out, int status, String reason, String contentType,
                           long length, String contentRange, String extra) throws IOException {
        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n");
        if (contentType != null && !contentType.isEmpty()) head.append("Content-Type: ").append(contentType).append("\r\n");
        head.append("Accept-Ranges: bytes\r\n");
        if (length >= 0) head.append("Content-Length: ").append(length).append("\r\n");
        if (contentRange != null && !contentRange.isEmpty()) head.append("Content-Range: ").append(contentRange).append("\r\n");
        if (extra != null && !extra.isEmpty()) head.append(extra).append("\r\n");
        head.append("Cache-Control: no-cache\r\n");
        head.append("Connection: close\r\n\r\n");
        out.write(head.toString().getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    private static String reasonPhrase(int status) {
        switch (status) {
            case 200: return "OK";
            case 206: return "Partial Content";
            case 404: return "Not Found";
            case 416: return "Range Not Satisfiable";
            default: return "Upstream";
        }
    }

    private static String readLine(BufferedInputStream in) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        int b;
        boolean any = false;
        while ((b = in.read()) != -1) {
            any = true;
            if (b == '\n') break;
            if (b != '\r') {
                line.write(b);
                if (line.size() > 8192) break;
            }
        }
        if (!any && line.size() == 0) return null;
        return line.toString(StandardCharsets.UTF_8.name());
    }

    private static long parseContentLength(String value) {
        if (value == null) return -1;
        try { return Long.parseLong(value.trim()); } catch (NumberFormatException bad) { return -1; }
    }

    static String mimeFor(String name) {
        String lower = name == null ? "" : name.toLowerCase(Locale.ROOT);
        int q = lower.indexOf('?');
        if (q >= 0) lower = lower.substring(0, q);
        if (lower.endsWith(".m3u8")) return "application/x-mpegURL";
        if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "video/mp4";
        if (lower.endsWith(".mkv")) return "video/x-matroska";
        if (lower.endsWith(".ts")) return "video/mp2t";
        if (lower.endsWith(".mov")) return "video/quicktime";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".aac")) return "audio/aac";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".key") || lower.endsWith(".bin")) return "application/octet-stream";
        return "application/octet-stream";
    }

    /**
     * 把 HLS 清单里所有真实地址（分片行、#EXT-X-KEY/MAP/MEDIA 的 URI）改写到本机代理：
     * 相对地址按清单自身 URL 解析成绝对地址，再整段 URL 编码挂在 proxyBase 后面。
     * 电视只连手机，不需要处理上游签名、Referer 与跨域。
     */
    static String rewritePlaylist(String playlist, String sourceUrl, String proxyBase) {
        if (playlist == null) return "";
        StringBuilder out = new StringBuilder();
        String[] lines = playlist.split("\r\n|\n", -1);
        Pattern uriAttr = Pattern.compile("URI=\"([^\"]+)\"");
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            String trimmed = line.trim();
            if (trimmed.isEmpty()) {
                out.append(line);
            } else if (trimmed.startsWith("#")) {
                Matcher m = uriAttr.matcher(line);
                StringBuffer sb = new StringBuffer();
                while (m.find()) {
                    String absolute = resolve(sourceUrl, m.group(1));
                    m.appendReplacement(sb, Matcher.quoteReplacement("URI=\"" + proxyBase + encodeSegment(absolute) + "\""));
                }
                m.appendTail(sb);
                out.append(sb);
            } else {
                out.append(proxyBase).append(encodeSegment(resolve(sourceUrl, trimmed)));
            }
            if (i < lines.length - 1) out.append("\n");
        }
        return out.toString();
    }

    private static String resolve(String base, String ref) {
        try {
            return new URL(new URL(base), ref.trim()).toString();
        } catch (Exception e) {
            return ref == null ? "" : ref.trim();
        }
    }
}
