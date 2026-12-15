package org.dpdns.zhuiju;

import static org.junit.Assert.*;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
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
}
