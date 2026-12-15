package org.dpdns.zhuiju;

import static org.junit.Assert.*;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;

public class CastHttpServerTest {
    private static final class Reply { int status; byte[] body; HttpURLConnection connection; }

    private Reply get(String address, String range) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(address).openConnection();
        c.setConnectTimeout(3000);
        c.setReadTimeout(3000);
        c.setInstanceFollowRedirects(false);
        if (range != null) c.setRequestProperty("Range", range);
        int status = c.getResponseCode();
        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        if (in != null) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            in.close();
        }
        Reply reply = new Reply();
        reply.status = status;
        reply.body = out.toByteArray();
        reply.connection = c;
        return reply;
    }

    @Test public void localFileServerSupportsRangeAndRejectsWrongTokenOrOtherPath() throws Exception {
        File dir = Files.createTempDirectory("cast-server").toFile();
        File video = new File(dir, "第1集.mp4");
        byte[] content = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".getBytes(StandardCharsets.UTF_8);
        Files.write(video.toPath(), content);
        File secret = new File(dir, "secret.mp4");
        Files.write(secret.toPath(), "TOP-SECRET".getBytes(StandardCharsets.UTF_8));

        CastHttpServer server = CastHttpServer.forLocalFile(video);
        server.start();
        try {
            String base = server.loopbackUrl(video.getName());
            Reply full = get(base, null);
            assertEquals(200, full.status);
            assertArrayEquals(content, full.body);
            assertEquals("bytes", full.connection.getHeaderField("Accept-Ranges"));
            assertEquals("video/mp4", full.connection.getHeaderField("Content-Type"));

            Reply part = get(base, "bytes=5-9");
            assertEquals(206, part.status);
            assertArrayEquals("56789".getBytes(StandardCharsets.UTF_8), part.body);
            assertEquals("bytes 5-9/" + content.length, part.connection.getHeaderField("Content-Range"));
            assertEquals(String.valueOf(5), part.connection.getHeaderField("Content-Length"));

            Reply suffix = get(base, "bytes=30-");
            assertEquals(206, suffix.status);
            assertEquals("UVWXYZ", new String(suffix.body, StandardCharsets.UTF_8));

            Reply invalidRange = get(base, "bytes=999-1000");
            assertEquals(416, invalidRange.status);

            String token = server.token();
            assertNotNull(token);
            assertTrue(token.length() >= 24);
            Reply wrongToken = get(base.replace(token, token.substring(0, token.length() - 1) + (token.endsWith("a") ? "b" : "a")), null);
            assertTrue("错误 token 必须拒绝", wrongToken.status == 403 || wrongToken.status == 404);
            Reply otherName = get(server.loopbackUrl("secret.mp4"), null);
            assertTrue("只暴露当前这一个文件", otherName.status == 403 || otherName.status == 404);
            Reply traversal = get(server.loopbackUrl("../secret.mp4"), null);
            assertTrue("目录穿越必须拒绝", traversal.status == 403 || traversal.status == 404);
            Reply missingToken = get("http://127.0.0.1:" + server.port() + "/cast/" + video.getName(), null);
            assertTrue("缺少 token 必须拒绝", missingToken.status == 403 || missingToken.status == 404);
        } finally {
            server.stop();
        }
        try {
            get(server.loopbackUrl(video.getName()), null);
            fail("退出投屏关闭服务后不应再能连接");
        } catch (java.net.ConnectException expected) { /* closed */ }
    }

    @Test public void hlsPlaylistRewriteKeepsEverySegmentBehindTheTokenProxy() {
        String playlist = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg-1.ts\n#EXTINF:6,\nhttps://cdn.example/v/seg-2.ts?sig=x\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXT-X-ENDLIST\n";
        String proxyBase = "http://192.168.1.5:8080/cast/tok/p/";
        String out = CastHttpServer.rewritePlaylist(playlist, "https://cdn.example/v/index.m3u8?token=1", proxyBase);
        assertTrue(out.contains("#EXTM3U"));
        assertTrue(out.contains("#EXTINF:6,"));
        assertFalse("相对分片必须改写到手机代理", out.contains("\nseg-1.ts\n"));
        assertFalse("绝对分片必须改写到手机代理", out.contains("https://cdn.example/v/seg-2.ts"));
        assertFalse("加密 key 也必须走手机代理", out.contains("URI=\"key.bin\""));
        assertTrue(out.contains(proxyBase));
        assertTrue(out.contains("#EXT-X-ENDLIST"));
    }

    /** 假内网服务：记录被连次数并回固定正文，用来证明被拒目标一次都没被访问。 */
    private static final class FakeInternalServer {
        final ServerSocket socket;
        final AtomicInteger hits = new AtomicInteger();
        final Thread thread;
        FakeInternalServer(String body) throws Exception {
            socket = new ServerSocket(0, 50, java.net.InetAddress.getByName("127.0.0.1"));
            thread = new Thread(() -> {
                while (!socket.isClosed()) {
                    try (Socket client = socket.accept()) {
                        hits.incrementAndGet();
                        java.io.BufferedReader reader = new java.io.BufferedReader(
                                new java.io.InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8));
                        String line;
                        while ((line = reader.readLine()) != null && !line.isEmpty()) { /* 读完请求头 */ }
                        byte[] payload = body.getBytes(StandardCharsets.UTF_8);
                        String head = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: "
                                + payload.length + "\r\nConnection: close\r\n\r\n";
                        client.getOutputStream().write(head.getBytes(StandardCharsets.UTF_8));
                        client.getOutputStream().write(payload);
                        client.getOutputStream().flush();
                    } catch (java.io.IOException closed) {
                        return;
                    }
                }
            });
            thread.setDaemon(true);
            thread.start();
        }
        int port() { return socket.getLocalPort(); }
        void close() throws Exception { socket.close(); }
    }

    private String proxySegmentUrl(CastHttpServer server, String target) {
        return "http://127.0.0.1:" + server.port() + "/cast/" + server.token() + "/p/"
                + CastHttpServer.encodeSegment(target);
    }

    @Test public void remotePlaylistProxyRejectsNonPublicSegmentsWithoutConnecting() throws Exception {
        FakeInternalServer internal = new FakeInternalServer("INTERNAL-SECRET");
        CastHttpServer server = CastHttpServer.forRemotePlaylist("http://93.184.216.34/index.m3u8", null);
        server.start();
        try {
            String[] blocked = {
                    "http://127.0.0.1:" + internal.port() + "/secret.ts",
                    "http://192.168.1.1/admin",
                    "http://10.0.0.5/seg.ts",
                    "http://172.16.0.5/seg.ts",
                    "http://169.254.169.254/latest/meta-data/",
                    "http://[::1]/secret.ts",
                    "http://0.0.0.0/secret.ts",
            };
            for (String target : blocked) {
                Reply reply = get(proxySegmentUrl(server, target), null);
                assertEquals("非公网分片地址必须在连接前拒绝: " + target, 403, reply.status);
            }
            assertEquals("被拒目标不许真的连上", 0, internal.hits.get());
        } finally {
            server.stop();
            internal.close();
        }
    }

    @Test public void remotePlaylistInitialUrlRejectsLoopbackWithoutConnecting() throws Exception {
        FakeInternalServer internal = new FakeInternalServer("#EXTM3U\nINTERNAL");
        CastHttpServer server = CastHttpServer.forRemotePlaylist(
                "http://127.0.0.1:" + internal.port() + "/index.m3u8", null);
        server.start();
        try {
            Reply reply = get(server.loopbackUrl("index.m3u8"), null);
            assertEquals(403, reply.status);
            assertEquals(0, internal.hits.get());
        } finally {
            server.stop();
            internal.close();
        }
    }

    @Test public void remoteFileRejectsLoopbackInitialUrlWithoutConnecting() throws Exception {
        FakeInternalServer internal = new FakeInternalServer("INTERNAL-SECRET");
        CastHttpServer server = CastHttpServer.forRemoteFile(
                "http://127.0.0.1:" + internal.port() + "/movie.mp4", null);
        server.start();
        try {
            Reply reply = get(server.loopbackUrl("movie.mp4"), null);
            assertEquals(403, reply.status);
            assertEquals(0, internal.hits.get());
        } finally {
            server.stop();
            internal.close();
        }
    }

    @Test public void publicAddressCheckAcceptsPublicAndRejectsEveryNonPublicRange() throws Exception {
        String[] rejected = {
                "127.0.0.1", "127.0.0.2", "10.1.2.3", "172.16.5.5", "172.31.255.1", "192.168.0.1",
                "169.254.169.254", "169.254.1.1", "100.64.0.1", "100.127.0.1", "0.0.0.0",
                "198.18.0.1", "192.0.2.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.0.0.1",
                "::1", "::", "fe80::1", "fd00::1", "fc00::1", "ff02::1", "2001:db8::1",
                "::ffff:127.0.0.1", "::ffff:192.168.1.1", "2002:7f00:1::",
        };
        for (String literal : rejected) {
            assertFalse("非公网地址必须拒绝: " + literal,
                    CastHttpServer.isPublicAddress(java.net.InetAddress.getByName(literal)));
        }
        String[] accepted = {
                "93.184.216.34", "8.8.8.8", "100.63.0.1", "172.15.0.1", "172.32.0.1",
                "198.17.0.1", "198.20.0.1", "192.169.0.1", "[2606:2800:220:1:248:1893:25c8:1946]",
        };
        for (String literal : accepted) {
            assertTrue("公网地址必须放行: " + literal,
                    CastHttpServer.isPublicAddress(java.net.InetAddress.getByName(literal)));
        }
        assertTrue(CastHttpServer.isPublicAddress(java.net.InetAddress.getByName("::ffff:93.184.216.34")));
        assertFalse(CastHttpServer.isPublicAddress(null));
    }

    @Test public void redirectTargetsAreResolvedAndCheckedPerHop() throws Exception {
        java.net.URL current = new java.net.URL("http://93.184.216.34/v/index.m3u8");
        assertEquals("http://93.184.216.34/seg.ts",
                CastHttpServer.resolveCheckedRedirect(current, "/seg.ts").toString());
        assertEquals("http://93.184.216.34/v/seg.ts",
                CastHttpServer.resolveCheckedRedirect(current, "seg.ts").toString());
        String[] blocked = {
                "http://127.0.0.1/admin",
                "http://192.168.1.1/admin",
                "//169.254.169.254/latest/meta-data/",
                "https://user:" + "secret" + "@93.184.216.34/seg.ts",
                "file:///etc/passwd",
                "ftp://93.184.216.34/seg.ts",
        };
        for (String location : blocked) {
            try {
                CastHttpServer.resolveCheckedRedirect(current, location);
                fail("重定向到非公网目标必须在连接前拒绝: " + location);
            } catch (CastHttpServer.BlockedTargetException expected) { /* 每跳校验拦下 */ }
        }
    }

    // ---- 审核三轮返修：DNS 预查与实际连接必须绑定（防 rebinding/TOCTOU）----
    // 旧码先 getAllByName 预查、再由 HttpURLConnection 独立二次解析连接；可控域名首次答公网、
    // 连接时改答回环/内网就能绕过预查。期望：连接器只用同一批校验过的地址，解析一次、校验与使用同一批。

    @Test public void castValidatingDnsResolvesOnceAndReturnsExactlyTheValidatedAddresses() throws Exception {
        java.util.concurrent.atomic.AtomicInteger calls = new java.util.concurrent.atomic.AtomicInteger();
        okhttp3.Dns fake = name -> {
            calls.incrementAndGet();
            return java.util.Collections.singletonList(java.net.InetAddress.getByName("93.184.216.34"));
        };
        java.util.List<java.net.InetAddress> result = CastHttpServer.validatingDns(fake).lookup("cdn.example");
        assertEquals("连接器必须收到唯一一次校验解析的结果", 1, calls.get());
        assertEquals(1, result.size());
        assertEquals("93.184.216.34", result.get(0).getHostAddress());
    }

    @Test public void castValidatingDnsRejectsPrivateAndMixedAnswersBeforeConnecting() throws Exception {
        for (String ip : new String[]{"127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.169.254", "::1"}) {
            okhttp3.Dns fake = name -> java.util.Collections.singletonList(java.net.InetAddress.getByName(ip));
            try {
                CastHttpServer.validatingDns(fake).lookup("rebind.example");
                fail("非公网 DNS 答案必须在连接前拒绝: " + ip);
            } catch (java.net.UnknownHostException expected) { /* 校验拦下 */ }
        }
        okhttp3.Dns mixed = name -> java.util.Arrays.asList(
                java.net.InetAddress.getByName("93.184.216.34"), java.net.InetAddress.getByName("127.0.0.1"));
        try {
            CastHttpServer.validatingDns(mixed).lookup("rebind.example");
            fail("公网+内网混答必须整批拒绝，不能只挑公网的连");
        } catch (java.net.UnknownHostException expected) { /* 校验拦下 */ }
    }

    @Test public void proxyHostnameReboundToLoopbackDnsRejectedInSingleLookupWithoutConnecting() throws Exception {
        FakeInternalServer internal = new FakeInternalServer("INTERNAL-SECRET");
        java.util.concurrent.atomic.AtomicInteger dnsCalls = new java.util.concurrent.atomic.AtomicInteger();
        CastHttpServer.setTestCastFallbackDns(name -> {
            dnsCalls.incrementAndGet();
            return java.util.Collections.singletonList(java.net.InetAddress.getByName("127.0.0.1"));
        });
        CastHttpServer server = CastHttpServer.forRemotePlaylist("http://93.184.216.34/index.m3u8", null);
        server.start();
        try {
            Reply reply = get(proxySegmentUrl(server, "http://rebind.example:" + internal.port() + "/secret.ts"), null);
            assertEquals("rebinding 到回环的域名必须在连接前拒绝", 403, reply.status);
            assertEquals("被拒目标不许真的连上", 0, internal.hits.get());
            assertEquals("只允许一次绑定校验的解析", 1, dnsCalls.get());
        } finally {
            CastHttpServer.setTestCastFallbackDns(null);
            server.stop();
            internal.close();
        }
    }
}
