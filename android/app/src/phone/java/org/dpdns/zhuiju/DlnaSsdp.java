package org.dpdns.zhuiju;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** SSDP 发现：组播搜 MediaRenderer，并解析响应头。纯解析部分与网络无关，可单测。 */
final class DlnaSsdp {
    private DlnaSsdp() { }

    static final String MULTICAST_ADDRESS = "239.255.255.250";
    static final int MULTICAST_PORT = 1900;
    static final String RENDERER_TYPE = "urn:schemas-upnp-org:device:MediaRenderer:1";

    static final class Response {
        final String location;
        final String st;
        final String usn;
        final String address;

        Response(String location, String st, String usn, String address) {
            this.location = location;
            this.st = st;
            this.usn = usn;
            this.address = address;
        }
    }

    static String searchRequest() {
        return "M-SEARCH * HTTP/1.1\r\n"
                + "HOST: " + MULTICAST_ADDRESS + ":" + MULTICAST_PORT + "\r\n"
                + "MAN: \"ssdp:discover\"\r\n"
                + "MX: 3\r\n"
                + "ST: " + RENDERER_TYPE + "\r\n"
                + "\r\n";
    }

    /** 解析一条 SSDP 响应；非 200、缺 Location 一律丢弃（返回 null）。头名大小写不敏感。 */
    static Response parseResponse(String raw, String address) {
        if (raw == null || raw.isEmpty()) return null;
        String[] lines = raw.split("\r\n|\n");
        if (lines.length == 0 || !lines[0].contains(" 200 ")) return null;
        Map<String, String> headers = new HashMap<>();
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon <= 0) continue;
            String name = lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT);
            String value = lines[i].substring(colon + 1).trim();
            headers.put(name, value);
        }
        String location = headers.get("location");
        if (location == null || location.isEmpty()) return null;
        String st = headers.get("st");
        String usn = headers.get("usn");
        return new Response(location, st == null ? "" : st, usn == null ? "" : usn, address);
    }

    static byte[] searchRequestBytes() {
        return searchRequest().getBytes(StandardCharsets.UTF_8);
    }
}
