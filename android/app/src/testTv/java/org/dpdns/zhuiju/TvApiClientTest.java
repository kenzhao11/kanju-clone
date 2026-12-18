package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class TvApiClientTest {
    private static class Connection extends HttpURLConnection {
        final int status;
        final byte[] response;
        final ByteArrayOutputStream output = new ByteArrayOutputStream();
        boolean disconnected;
        Map<String, List<String>> headers = Collections.emptyMap();
        Connection(int status, String response) throws Exception {
            super(new URL("https://zhuiju.dpdns.org/api/test"));
            this.status = status;
            this.response = response.getBytes(StandardCharsets.UTF_8);
        }
        @Override public int getResponseCode() { return status; }
        @Override public InputStream getInputStream() { return new ByteArrayInputStream(response); }
        @Override public InputStream getErrorStream() { return getInputStream(); }
        @Override public OutputStream getOutputStream() { return output; }
        @Override public Map<String, List<String>> getHeaderFields() { return headers; }
        @Override public void disconnect() { disconnected = true; }
        @Override public boolean usingProxy() { return false; }
        @Override public void connect() { }
    }
    private TvApiClient client(Connection connection) {
        return new TvApiClient("https://zhuiju.dpdns.org", "") {
            @Override protected HttpURLConnection connect(String path) { return connection; }
        };
    }
    @Test public void defaultsToTheProductionWebsiteApi() {
        assertEquals("https://zhuiju.dpdns.org", TvApiClient.DEFAULT_BASE);
    }
    @Test public void normalizesServiceAndRejectsCredentialBearingOrInsecureAddresses() {
        assertEquals("https://zhuiju.dpdns.org", TvApiClient.normalizeBase("https://ZHUiju.dpdns.org/"));
        for (String value : new String[] {"http://test.example", "https://user:secret@test.example", "https://test.example/api", "https://test.example/?token=x", "https://test.example:444", "https://test.example/#x", "https:///missing"}) {
            try { TvApiClient.normalizeBase(value); fail(value); } catch (IllegalArgumentException expected) { }
        }
    }
    @Test public void postPreservesAuthorizationAndJsonBody() throws Exception {
        Connection connection = new Connection(200, "{\"ok\":true}");
        client(connection).request("/api/user/progress", "PUT", new JSONObject().put("idx", 18), "device-token");
        assertEquals("Bearer device-token", connection.getRequestProperty("Authorization"));
        assertEquals(18, new JSONObject(connection.output.toString("UTF-8")).getInt("idx"));
        assertTrue(connection.disconnected);
    }
    @Test public void distinguishesSiteGateFromExpiredAccount() throws Exception {
        Connection gate = new Connection(401, "{\"error\":\"unauthorized\"}");
        try { client(gate).request("/api/health", "GET", null, ""); fail(); }
        catch (TvApiClient.ApiException error) { assertTrue(error.siteAccessRequired); assertEquals(401, error.status); }
        Connection account = new Connection(401, "{\"error\":\"请先登录\"}");
        try { client(account).request("/api/auth/me", "GET", null, "expired"); fail(); }
        catch (TvApiClient.ApiException error) { assertFalse(error.siteAccessRequired); }
    }
    @Test public void htmlResponseDoesNotBecomeCrypticJsonError() throws Exception {
        Connection connection = new Connection(200, "<html>login</html>");
        try { client(connection).request("/api/list", "GET", null, ""); fail(); }
        catch (TvApiClient.ApiException error) { assertTrue(error.siteAccessRequired); }
        assertTrue(connection.disconnected);
    }
    @Test public void redirectsDoNotForwardBearerCredentials() throws Exception {
        Connection connection = new Connection(302, "");
        try { client(connection).request("/api/auth/me", "GET", null, "secret-token"); fail(); }
        catch (TvApiClient.ApiException error) { assertEquals(302, error.status); }
        assertTrue(connection.disconnected);
    }
    @Test public void siteUnlockExtractsOnlyAccessCookieAndEncodesPassword() throws Exception {
        Connection connection = new Connection(302, "");
        connection.headers = Collections.singletonMap("Set-Cookie", Collections.singletonList("zj_auth=signed-value; HttpOnly; Secure; Path=/"));
        assertEquals("zj_auth=signed-value", client(connection).unlockSite("a&b+c"));
        assertTrue(connection.output.toString("UTF-8").contains("a%26b%2Bc"));
    }
    @Test public void invalidUnlockDoesNotReturnCookie() throws Exception {
        Connection connection = new Connection(403, "wrong");
        try { client(connection).unlockSite("wrong"); fail(); }
        catch (TvApiClient.ApiException error) { assertEquals(403, error.status); }
    }

    @Test public void actualConnectionConfigurationDisablesRedirectsAndBindsCookieToChosenServer() throws Exception {
        TvApiClient client = new TvApiClient("https://zhuiju.dpdns.org", "zj_auth=test-value");
        HttpURLConnection connection = client.connect("/api/play?show=test&ep=18");
        assertFalse(connection.getInstanceFollowRedirects());
        assertEquals(65000, connection.getReadTimeout());
        assertEquals("zj_auth=test-value", connection.getRequestProperty("Cookie"));
        assertNull(connection.getRequestProperty("Authorization"));
        assertEquals("zhuiju.dpdns.org", connection.getURL().getHost());
        connection.disconnect();
        try { client.connect("//attacker.example/api"); fail(); } catch (IllegalArgumentException expected) { }
    }
    @Test public void oversizedResponseIsRejectedAndConnectionCloses() throws Exception {
        char[] body = new char[8 * 1024 * 1024 + 1];
        java.util.Arrays.fill(body, 'x');
        Connection connection = new Connection(200, new String(body));
        try { client(connection).request("/api/show", "GET", null, ""); fail(); }
        catch (Exception expected) { assertTrue(expected.getMessage().contains("过大")); }
        assertTrue(connection.disconnected);
    }
}
