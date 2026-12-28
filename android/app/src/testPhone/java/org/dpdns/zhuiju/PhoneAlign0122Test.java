package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import android.content.Context;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/** iOS 0.1.20 build31 对齐（0.1.22 code33）红测：未校验片源放行、mp4 下载、探针+strict、跨域、请求头、单文件合成。 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class PhoneAlign0122Test {
    private static byte[] avcFixture() throws Exception {
        java.nio.file.Path cursor=java.nio.file.Paths.get(System.getProperty("user.dir")).toAbsolutePath();
        while(cursor!=null){java.nio.file.Path fixture=cursor.resolve("Tests/fixtures/avc-baseline-320x180-mono.ts");if(java.nio.file.Files.isRegularFile(fixture))return java.nio.file.Files.readAllBytes(fixture);cursor=cursor.getParent();}
        throw new java.io.IOException("valid AVC transport stream fixture missing");
    }
    private static void assertPlayableMp4(File file) throws Exception {
        byte[] bytes=java.nio.file.Files.readAllBytes(file.toPath());assertTrue("fake muxer output carries MP4 ftyp signature",bytes.length>7&&bytes[4]=='f'&&bytes[5]=='t'&&bytes[6]=='y'&&bytes[7]=='p');
    }
    private Context context;
    private PhoneDownloadQueue queue;
    private PhoneDownloadWorker worker;

    @Before public void open() {
        HlsDownloadEngine.setRemuxFactoryForTests(new PhoneTestRemuxFactory());
        probeFollowRedirects.clear();
        context = RuntimeEnvironment.getApplication();
        context.deleteDatabase("phone-downloads.db");
        queue = new PhoneDownloadQueue(context);
    }
    @After public void close() {
        if (worker != null) { worker.close(); }
        worker = null;
        PhoneDownloadResolver.setTestConnectionFactory(null);
        PhoneDownloadResolver.setTestProbeFallbackDns(null);
        PhoneDownloadWorker.setTestConnectionFactory(null);
        HlsDownloadEngine.setTestConnectionFactory(null);
        HlsDownloadEngine.setTestFetcher(null);
        HlsDownloadEngine.setRemuxFactoryForTests(null);
        if (queue != null) queue.close();
    }

    private static String playJson(String showId, int idx, boolean verified, String kind, String url) throws Exception {
        return new JSONObject().put("showId", showId).put("idx", idx).put("verified", verified)
                .put("kind", kind).put("url", url).put("episodeNumber", idx + 1).toString();
    }

    private static HttpURLConnection stubConn(URL url, int status, byte[] body) {
        return stubConn(url, status, body, null);
    }

    private static HttpURLConnection stubConn(URL url, int status, byte[] body, String location) {
        return new HttpURLConnection(url) {
            @Override public void disconnect() { }
            @Override public boolean usingProxy() { return false; }
            @Override public void connect() { }
            @Override public int getResponseCode() { return status; }
            @Override public int getContentLength() { return body == null ? -1 : body.length; }
            @Override public InputStream getInputStream() { return new ByteArrayInputStream(body == null ? new byte[0] : body); }
            @Override public String getHeaderField(String name) { return "Location".equalsIgnoreCase(name) ? location : null; }
            @Override public void setInstanceFollowRedirects(boolean follow) {
                probeFollowRedirects.add(follow);
                super.setInstanceFollowRedirects(follow);
            }
        };
    }
    private static final List<Boolean> probeFollowRedirects = Collections.synchronizedList(new ArrayList<>());

    // ---- 必改2：解析层放行未校验、收 mp4、防串集保留 ----

    @Test public void resolverAcceptsUnverifiedMp4SignedUrlWithoutExtension() throws Exception {
        // 多喜一家人式签名链接：路径无 .mp4 后缀，kind=mp4，verified=false。
        String json = playJson("show", 0, false, "mp4", "https://v26.example/d8315eb/video/tos/token123/?a=1");
        JSONObject item = PhoneDownloadResolver.validateResolution("show", "0", json);
        assertNotNull("unverified mp4 must be accepted like iOS", item);
        assertEquals("mp4", item.getString("kind"));
        assertFalse("validated item must carry the real verified flag", item.optBoolean("verified", true));
    }

    @Test public void resolverNormalizesMp4KindWithM3u8UrlToHls() throws Exception {
        String json = playJson("show", 1, false, "mp4", "https://cdn.example/v/2.m3u8?token=x");
        JSONObject item = PhoneDownloadResolver.validateResolution("show", "1", json);
        assertNotNull(item);
        assertEquals("hls", item.getString("kind"));
    }

    @Test public void resolverStillRejectsMismatchHttpCredentialsAndPageUrls() throws Exception {
        assertNull(PhoneDownloadResolver.validateResolution("show", "0",
                playJson("other", 0, false, "mp4", "https://cdn.example/v.mp4")));
        assertNull(PhoneDownloadResolver.validateResolution("show", "0",
                playJson("show", 1, false, "mp4", "https://cdn.example/v.mp4")));
        assertNull(PhoneDownloadResolver.validateResolution("show", "0",
                playJson("show", 0, false, "mp4", "http://cdn.example/v.mp4")));
        assertNull(PhoneDownloadResolver.validateResolution("show", "0",
                playJson("show", 0, false, "mp4", "https://user:pw@cdn.example/v.mp4")));
        assertNull(PhoneDownloadResolver.validateResolution("show", "0",
                playJson("show", 0, false, "mp4", "https://zhuiju.dpdns.org/player/?id=show")));
        assertNull(PhoneDownloadResolver.validateResolution("show", "0",
                playJson("show", 0, false, "page", "https://cdn.example/v.mp4")));
    }

    @Test public void queueEnqueuesTentativeAndRetryAcceptsTentativeFreshSource() throws Exception {
        JSONObject item = queue.enqueue(new JSONObject().put("showId", "tent").put("epKey", "0")
                .put("title", "T").put("epLabel", "第1集").put("url", "https://cdn.example/v.mp4")
                .put("kind", "mp4").put("verified", false));
        assertNotNull("tentative episode must persist in queue", item);
        long generation = queue.claim().getJSONObject(0).getLong("generation");
        assertTrue(queue.fail(item.getString("id"), generation, "片源服务器返回 403"));
        JSONObject retried = queue.retry(item.getString("id"), new JSONObject().put("showId", "tent")
                .put("epKey", "0").put("url", "https://cdn.example/fresh.mp4").put("kind", "mp4").put("verified", false));
        assertNotNull("retry with tentative fresh source must be accepted", retried);
        assertEquals("queued", retried.getString("status"));
    }

    // ---- 必改2：探针 + strict 只重试一次（照 iOS probeTentativeUrl 语义） ----

    @Test public void tentativeProbe403ReResolvesOnceWithStrict() throws Exception {
        List<String> apiCalls = Collections.synchronizedList(new ArrayList<>());
        PhoneDownloadResolver.setTestConnectionFactory(url -> {
            String u = url.toString();
            if (u.contains("/api/play")) {
                apiCalls.add(u);
                if (u.contains("strict=1")) return stubConn(url, 200,
                        playJson("show", 0, true, "mp4", "https://cdn.example/strict.mp4").getBytes(StandardCharsets.UTF_8));
                return stubConn(url, 200,
                        playJson("show", 0, false, "mp4", "https://cdn.example/dead.mp4").getBytes(StandardCharsets.UTF_8));
            }
            return stubConn(url, 403, new byte[0]); // probe of dead link
        });
        JSONObject resolved = PhoneDownloadResolver.resolve(context, "show", "0", "", "T", "第1集", null);
        assertEquals("https://cdn.example/strict.mp4", resolved.getString("url"));
        assertEquals("strict must be requested exactly once", 1,
                apiCalls.stream().filter(c -> c.contains("strict=1")).count());
        assertEquals("one plain + one strict api call", 2, apiCalls.size());
    }

    @Test public void tentativeProbe206KeepsOriginalWithoutStrictCall() throws Exception {
        List<String> apiCalls = Collections.synchronizedList(new ArrayList<>());
        PhoneDownloadResolver.setTestConnectionFactory(url -> {
            String u = url.toString();
            if (u.contains("/api/play")) {
                apiCalls.add(u);
                return stubConn(url, 200,
                        playJson("show", 0, false, "mp4", "https://cdn.example/alive.mp4").getBytes(StandardCharsets.UTF_8));
            }
            return stubConn(url, 206, new byte[]{1});
        });
        JSONObject resolved = PhoneDownloadResolver.resolve(context, "show", "0", "", "T", "第1集", null);
        assertEquals("https://cdn.example/alive.mp4", resolved.getString("url"));
        assertEquals(1, apiCalls.size());
    }

    @Test public void tentativeProbeUnknownStatusKeepsOriginal() throws Exception {
        List<String> apiCalls = Collections.synchronizedList(new ArrayList<>());
        PhoneDownloadResolver.setTestConnectionFactory(url -> {
            String u = url.toString();
            if (u.contains("/api/play")) {
                apiCalls.add(u);
                return stubConn(url, 200,
                        playJson("show", 0, false, "mp4", "https://cdn.example/alive.mp4").getBytes(StandardCharsets.UTF_8));
            }
            return stubConn(url, 302, new byte[0]); // redirect to real file: iOS probe treats as unknown -> keep original
        });
        JSONObject resolved = PhoneDownloadResolver.resolve(context, "show", "0", "", "T", "第1集", null);
        assertEquals("https://cdn.example/alive.mp4", resolved.getString("url"));
        assertEquals(1, apiCalls.size());
    }

    @Test public void tentativeHlsBadManifestReResolvesWithStrict() throws Exception {
        PhoneDownloadResolver.setTestConnectionFactory(url -> {
            String u = url.toString();
            if (u.contains("/api/play")) {
                if (u.contains("strict=1")) return stubConn(url, 200,
                        playJson("show", 0, true, "hls", "https://cdn.example/strict.m3u8").getBytes(StandardCharsets.UTF_8));
                return stubConn(url, 200,
                        playJson("show", 0, false, "hls", "https://cdn.example/dead.m3u8").getBytes(StandardCharsets.UTF_8));
            }
            return stubConn(url, 200, "<html>not a playlist</html>".getBytes(StandardCharsets.UTF_8));
        });
        JSONObject resolved = PhoneDownloadResolver.resolve(context, "show", "0", "", "T", "第1集", null);
        assertEquals("https://cdn.example/strict.m3u8", resolved.getString("url"));
    }

    // ---- 审核返修：探针不得自动跟随重定向，逐跳校验后才可请求 ----

    @Test public void tentativeProbeDoesNotFollowRedirectToLoopbackAndReResolvesStrict() throws Exception {
        List<String> apiCalls = Collections.synchronizedList(new ArrayList<>());
        List<String> probeCalls = Collections.synchronizedList(new ArrayList<>());
        PhoneDownloadResolver.setTestConnectionFactory(url -> {
            String u = url.toString();
            if (u.contains("/api/play")) {
                apiCalls.add(u);
                if (u.contains("strict=1")) return stubConn(url, 200,
                        playJson("show", 0, true, "mp4", "https://cdn.example/strict.mp4").getBytes(StandardCharsets.UTF_8));
                return stubConn(url, 200,
                        playJson("show", 0, false, "mp4", "https://cdn.example/dead.mp4").getBytes(StandardCharsets.UTF_8));
            }
            probeCalls.add(u);
            return stubConn(url, 302, new byte[0], "http://127.0.0.1/secret");
        });
        JSONObject resolved = PhoneDownloadResolver.resolve(context, "show", "0", "", "T", "第1集", null);
        assertEquals("invalid redirect target is a definite dead probe: strict re-resolve once",
                "https://cdn.example/strict.mp4", resolved.getString("url"));
        assertEquals(1, apiCalls.stream().filter(c -> c.contains("strict=1")).count());
        assertEquals("loopback redirect target must never be requested", 1, probeCalls.size());
        assertFalse("probe must not enable automatic redirects: " + probeFollowRedirects,
                probeFollowRedirects.contains(Boolean.TRUE));
    }

    @Test public void tentativeProbeRejectsPrivateNonDefaultPortAndUserinfoRedirects() throws Exception {
        String[] badLocations = {
                "https://10.0.0.5/secret.mp4",
                "https://user:pw@cdn.example/secret.mp4",
                "http://cdn.example/secret.mp4",
                "https://localhost/secret.mp4"};
        for (String bad : badLocations) {
            List<String> probeCalls = Collections.synchronizedList(new ArrayList<>());
            PhoneDownloadResolver.setTestConnectionFactory(url -> {
                String u = url.toString();
                if (u.contains("/api/play")) {
                    if (u.contains("strict=1")) return stubConn(url, 200,
                            playJson("show", 0, true, "mp4", "https://cdn.example/strict.mp4").getBytes(StandardCharsets.UTF_8));
                    return stubConn(url, 200,
                            playJson("show", 0, false, "mp4", "https://cdn.example/dead.mp4").getBytes(StandardCharsets.UTF_8));
                }
                probeCalls.add(u);
                return stubConn(url, 302, new byte[0], bad);
            });
            JSONObject resolved = PhoneDownloadResolver.resolve(context, "show", "0", "", "T", "第1集", null);
            assertEquals("bad redirect " + bad + " must fall back to strict", "https://cdn.example/strict.mp4", resolved.getString("url"));
            assertEquals("bad redirect target must never be requested: " + bad, 1, probeCalls.size());
        }
        PhoneDownloadResolver.setTestConnectionFactory(url->{String u=url.toString();if(u.contains("/api/play")){if(u.contains("strict=1"))return stubConn(url,200,playJson("show",0,true,"mp4","https://cdn.example/strict.mp4").getBytes(StandardCharsets.UTF_8));return stubConn(url,200,playJson("show",0,false,"mp4","https://cdn.example:8443/secret.mp4").getBytes(StandardCharsets.UTF_8));}return stubConn(url,206,new byte[]{1});});
        JSONObject publicPort=PhoneDownloadResolver.resolve(context,"show","0","","T","第1集",null);
        assertEquals("HTTPS non-default port remains eligible for download probe","https://cdn.example:8443/secret.mp4",publicPort.getString("url"));
        assertFalse("probe must not enable automatic redirects", probeFollowRedirects.contains(Boolean.TRUE));
    }

    @Test public void tentativeProbeFollowsValidatedHttpsRedirect() throws Exception {
        List<String> apiCalls = Collections.synchronizedList(new ArrayList<>());
        List<String> probeCalls = Collections.synchronizedList(new ArrayList<>());
        PhoneDownloadResolver.setTestConnectionFactory(url -> {
            String u = url.toString();
            if (u.contains("/api/play")) {
                apiCalls.add(u);
                return stubConn(url, 200,
                        playJson("show", 0, false, "mp4", "https://cdn.example/alias.mp4").getBytes(StandardCharsets.UTF_8));
            }
            probeCalls.add(u);
            if (u.equals("https://cdn.example/alias.mp4")) return stubConn(url, 302, new byte[0], "https://cdn2.example/alive.mp4");
            return stubConn(url, 206, new byte[]{1});
        });
        JSONObject resolved = PhoneDownloadResolver.resolve(context, "show", "0", "", "T", "第1集", null);
        assertEquals("https://cdn.example/alias.mp4", resolved.getString("url"));
        assertEquals("validated redirect must be probed instead of strict", 1, apiCalls.size());
        assertEquals(Arrays.asList("https://cdn.example/alias.mp4", "https://cdn2.example/alive.mp4"), new ArrayList<>(probeCalls));
        assertFalse(probeFollowRedirects.contains(Boolean.TRUE));
    }

    @Test public void tentativeHlsProbeFollowsValidatedRedirectToPlaylist() throws Exception {
        List<String> apiCalls = Collections.synchronizedList(new ArrayList<>());
        PhoneDownloadResolver.setTestConnectionFactory(url -> {
            String u = url.toString();
            if (u.contains("/api/play")) {
                apiCalls.add(u);
                if (u.contains("strict=1")) return stubConn(url, 200,
                        playJson("show", 0, true, "hls", "https://cdn.example/strict.m3u8").getBytes(StandardCharsets.UTF_8));
                return stubConn(url, 200,
                        playJson("show", 0, false, "hls", "https://cdn.example/alias.m3u8").getBytes(StandardCharsets.UTF_8));
            }
            if (u.equals("https://cdn.example/alias.m3u8")) return stubConn(url, 302, new byte[0], "/real/list.m3u8");
            return stubConn(url, 200, "#EXTM3U\n#EXT-X-ENDLIST\n".getBytes(StandardCharsets.UTF_8));
        });
        JSONObject resolved = PhoneDownloadResolver.resolve(context, "show", "0", "", "T", "第1集", null);
        assertEquals("https://cdn.example/alias.m3u8", resolved.getString("url"));
        assertEquals(1, apiCalls.size());
    }

    @Test public void tentativeProbeStopsRedirectLoopAndReResolvesStrict() throws Exception {
        List<String> apiCalls = Collections.synchronizedList(new ArrayList<>());
        List<String> probeCalls = Collections.synchronizedList(new ArrayList<>());
        PhoneDownloadResolver.setTestConnectionFactory(url -> {
            String u = url.toString();
            if (u.contains("/api/play")) {
                apiCalls.add(u);
                if (u.contains("strict=1")) return stubConn(url, 200,
                        playJson("show", 0, true, "mp4", "https://cdn.example/strict.mp4").getBytes(StandardCharsets.UTF_8));
                return stubConn(url, 200,
                        playJson("show", 0, false, "mp4", "https://cdn.example/loop.mp4").getBytes(StandardCharsets.UTF_8));
            }
            probeCalls.add(u);
            return stubConn(url, 302, new byte[0], "https://cdn.example/loop.mp4");
        });
        JSONObject resolved = PhoneDownloadResolver.resolve(context, "show", "0", "", "T", "第1集", null);
        assertEquals("https://cdn.example/strict.mp4", resolved.getString("url"));
        assertTrue("redirect loop must be bounded, was " + probeCalls.size(), probeCalls.size() <= 6);
        assertEquals(1, apiCalls.stream().filter(c -> c.contains("strict=1")).count());
    }

    // ---- 审核二轮返修：DNS 校验与实际连接必须绑定（防 TOCTOU/rebinding）----
    // 旧探针先用 InetAddress.getAllByName() 预查、再让 HttpURLConnection 独立二次解析域名连过去；
    // 可控域名首次答公网、连接时改答 127.0.0.1 就能绕过预查连到内网。
    // 期望：解析只做一次，校验过的同一批地址直接交给连接器，内网答案在发出任何连接前就拒绝。

    @Test public void validatingDnsReturnsExactlyTheValidatedAddressesAndResolvesOnce() throws Exception {
        java.util.concurrent.atomic.AtomicInteger calls = new java.util.concurrent.atomic.AtomicInteger();
        okhttp3.Dns fake = name -> {
            calls.incrementAndGet();
            return Collections.singletonList(InetAddress.getByName("8.8.8.8"));
        };
        List<InetAddress> result = PhoneDownloadResolver.validatingDns(fake).lookup("cdn.example");
        assertEquals("the connector must receive the result of the single validated lookup", 1, calls.get());
        assertEquals(1, result.size());
        assertEquals("8.8.8.8", result.get(0).getHostAddress());
    }

    @Test public void validatingDnsRejectsPrivateAnswersBeforeAnyConnection() throws Exception {
        for (String ip : new String[]{"127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.1.1"}) {
            okhttp3.Dns fake = name -> Collections.singletonList(InetAddress.getByName(ip));
            try {
                PhoneDownloadResolver.validatingDns(fake).lookup("rebind.example");
                fail("private DNS answer " + ip + " must be rejected");
            } catch (UnknownHostException expected) { }
        }
        // 公网+内网混答也必须整批拒绝，不能只挑公网的连
        okhttp3.Dns mixed = name -> Arrays.asList(InetAddress.getByName("8.8.8.8"), InetAddress.getByName("127.0.0.1"));
        try {
            PhoneDownloadResolver.validatingDns(mixed).lookup("rebind.example");
            fail("mixed public/private DNS answers must be rejected");
        } catch (UnknownHostException expected) { }
    }

    @Test public void tentativeProbeReboundToLoopbackDnsNeverConnectsAndReResolvesStrict() throws Exception {
        List<String> apiCalls = Collections.synchronizedList(new ArrayList<>());
        java.util.concurrent.atomic.AtomicInteger dnsCalls = new java.util.concurrent.atomic.AtomicInteger();
        // api 走既有桩工厂；探针走生产 OkHttp 路径，但 DNS 回落到测试假解析：域名被 rebinding 成回环
        PhoneDownloadResolver.setTestProbeFallbackDns(name -> {
            dnsCalls.incrementAndGet();
            return Collections.singletonList(InetAddress.getByName("127.0.0.1"));
        });
        PhoneDownloadResolver.setTestConnectionFactory(url -> {
            String u = url.toString();
            if (u.contains("/api/play")) {
                apiCalls.add(u);
                if (u.contains("strict=1")) return stubConn(url, 200,
                        playJson("show", 0, true, "mp4", "https://cdn.example/strict.mp4").getBytes(StandardCharsets.UTF_8));
                return stubConn(url, 200,
                        playJson("show", 0, false, "mp4", "https://cdn.example/rebound.mp4").getBytes(StandardCharsets.UTF_8));
            }
            throw new AssertionError("probe must not use the stub factory when the pinned-DNS path is active: " + u);
        });
        JSONObject resolved = PhoneDownloadResolver.resolve(context, "show", "0", "", "T", "第1集", null);
        assertEquals("rebound-to-loopback probe is a definite denial: strict re-resolve once",
                "https://cdn.example/strict.mp4", resolved.getString("url"));
        assertEquals(1, apiCalls.stream().filter(c -> c.contains("strict=1")).count());
        assertEquals("exactly one validated DNS lookup must feed the connection", 1, dnsCalls.get());
    }

    // ---- 必改3：HLS 子资源允许跨域(https 公网)，内网/回环仍拦 ----

    @Test public void hlsChildAllowsCrossDomainHttpsButRejectsHttpAndPrivate() throws Exception {
        URL base = new URL("https://lf1.wikjdd.cn/index.m3u8?verify=x");
        DownloadAddressPolicy.child(base, new URL("https://p3.other-cdn.example/seg.ts?verify=y")); // must not throw
        try { DownloadAddressPolicy.child(base, new URL("http://p3.other-cdn.example/seg.ts")); fail("http child accepted"); }
        catch (IllegalArgumentException expected) { }
        try { DownloadAddressPolicy.child(base, new URL("https://127.0.0.1/seg.ts")); fail("loopback child accepted"); }
        catch (IllegalArgumentException expected) { }
        try { DownloadAddressPolicy.child(base, new URL("https://user:pw@p3.other-cdn.example/seg.ts")); fail("userinfo child accepted"); }
        catch (IllegalArgumentException expected) { }
    }

    // ---- 必改4：媒体请求头 UA + Referer ----

    @Test public void hlsSegmentFetchCarriesBrowserUaAndReferer() throws Exception {
        Map<String, String> seen = new ConcurrentHashMap<>();
        HlsDownloadEngine.setTestConnectionFactory(url -> new HttpURLConnection(url) {
            @Override public void disconnect() { }
            @Override public boolean usingProxy() { return false; }
            @Override public void connect() { }
            @Override public void setRequestProperty(String key, String value) { seen.put(key, value); }
            @Override public int getResponseCode() { return 200; }
            @Override public int getContentLength() { return 3; }
            @Override public InputStream getInputStream() { return new ByteArrayInputStream(new byte[]{1, 2, 3}); }
        });
        HlsDownloadEngine.fetchForTest(new URL("https://cdn.example/seg.ts"), () -> true);
        assertTrue("UA must look like a browser: " + seen.get("User-Agent"),
                seen.getOrDefault("User-Agent", "").contains("Mozilla/"));
        assertEquals("https://zhuiju.dpdns.org/", seen.get("Referer"));
    }

    @Test public void directMp4FetchCarriesBrowserUaAndReferer() throws Exception {
        Map<String, String> seen = new ConcurrentHashMap<>();
        JSONObject request = new JSONObject().put("showId", "hdr").put("epKey", "0").put("title", "H")
                .put("epLabel", "第1集").put("url", "https://cdn.example/ep.mp4").put("kind", "mp4").put("verified", false);
        assertNotNull(queue.enqueue(request));
        PhoneDownloadWorker.setTestConnectionFactory(url -> new HttpURLConnection(url) {
            @Override public void disconnect() { }
            @Override public boolean usingProxy() { return false; }
            @Override public void connect() { }
            @Override public void setRequestProperty(String key, String value) { seen.put(key, value); }
            @Override public int getResponseCode() { return 200; }
            @Override public int getContentLength() { return 3; }
            @Override public InputStream getInputStream() { return new ByteArrayInputStream(new byte[]{1, 2, 3}); }
        });
        CountDownLatch done = new CountDownLatch(1);
        worker = new PhoneDownloadWorker(context, queue, (event, task) -> { if ("done".equals(event)) done.countDown(); });
        worker.kick();
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (done.getCount() != 0 && System.nanoTime() < deadline) {
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
            done.await(10, TimeUnit.MILLISECONDS);
        }
        assertEquals("mp4 download must complete", 0, done.getCount());
        assertTrue("UA must look like a browser: " + seen.get("User-Agent"),
                seen.getOrDefault("User-Agent", "").contains("Mozilla/"));
        assertEquals("https://zhuiju.dpdns.org/", seen.get("Referer"));
    }

    // ---- 必改5：HLS 合成单文件 ----
    // (single-file synthesis itself is covered by updated PhoneDownloadWorkerTest/PhoneCdnDownloadTest;
    //  here we pin the completed artifact contract through the worker)

    @Test public void hlsWorkerSynthesizesSingleMp4File() throws Exception {
        final byte[] media=avcFixture();
        HlsDownloadEngine.setTestFetcher((url, offset, length) -> {
            String path = url.getPath();
            if (path.endsWith("master.m3u8")) return "#EXTM3U\n#EXTINF:1.0,\na.ts\n#EXTINF:1.0,\nb.ts\n#EXT-X-ENDLIST\n".getBytes(StandardCharsets.UTF_8);
            if (path.endsWith("a.ts") || path.endsWith("b.ts")) return media;
            throw new IllegalArgumentException("unexpected " + url);
        });
        JSONObject item = queue.enqueue(new JSONObject().put("showId", "synth").put("epKey", "0")
                .put("title", "合成剧").put("epLabel", "第1集").put("url", "https://media.example/master.m3u8")
                .put("kind", "hls").put("verified", false));
        assertNotNull(item);
        CountDownLatch done = new CountDownLatch(1);
        java.util.concurrent.atomic.AtomicReference<JSONObject> result = new java.util.concurrent.atomic.AtomicReference<>();
        worker = new PhoneDownloadWorker(context, queue, (event, task) -> { if ("done".equals(event)||"failed".equals(event)) { result.set(task); done.countDown(); } });
        worker.kick();
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (done.getCount() != 0 && System.nanoTime() < deadline) {
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
            done.await(10, TimeUnit.MILLISECONDS);
        }
        assertNotNull(result.get());
        File completed = new File(result.get().getString("path"));
        assertTrue("completed artifact must be a single file", completed.isFile());
        assertTrue("completed artifact must be named like iOS: " + completed.getName(),
                completed.getName().equals("合成剧 第1集.mp4"));
        assertPlayableMp4(completed);
        assertFalse("no leftover bundle dir", new File(completed.getParentFile(), "hls-" + item.getString("id")).exists());
        assertFalse("no leftover partial dir", new File(completed.getParentFile(), ".hls-" + item.getString("id") + ".partial").exists());
        assertEquals(completed.length(), queue.snapshot().getJSONObject(0).getLong("total"));
        // 分享：单文件可分享；离线播放允许清单必须包含它
        assertTrue(PhoneDownloadLibrary.isShareableCompletedFile(
                new File(context.getFilesDir(), "Downloads"), "done", completed.getAbsolutePath()));
        assertTrue(PhoneOfflinePlaylist.allowedFiles(context,
                new JSONObject(result.get().toString()).put("status", "done")).contains(completed.getCanonicalPath()));
    }

    // ---- 必改1：bootstrap 同步（安卓副本不得再带 verified 硬门） ----

    @Test public void shippedAndroidBootstrapHasNoVerifiedGate() throws Exception {
        byte[] bytes;
        try (InputStream in = context.getAssets().open("app-bootstrap.js")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            bytes = out.toByteArray();
        }
        String source = new String(bytes, StandardCharsets.UTF_8);
        assertFalse("android bootstrap must not gate on verified !== true",
                source.contains("data.verified !== true"));
        assertTrue("android bootstrap must carry the iOS tentative probe",
                source.contains("probeTentativeUrl"));
    }
}
