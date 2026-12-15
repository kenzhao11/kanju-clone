package org.dpdns.zhuiju;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** DLNA 客户端：SSDP 搜索 + 设备描述拉取 + SOAP 控制。响应解析为静态纯函数（可单测）。 */
final class DlnaClient {
    private DlnaClient() { }

    // ---------- 纯解析 ----------

    static String tagText(String xml, String tag) {
        return DlnaDevice.firstTagText(xml, tag);
    }

    static String parseTransportState(String xml) {
        String state = tagText(xml, "CurrentTransportState");
        return state == null ? "" : state.trim();
    }

    static long parsePositionMs(String xml) {
        return parseDlnaTime(tagText(xml, "RelTime"));
    }

    static long parseDurationMs(String xml) {
        return parseDlnaTime(tagText(xml, "TrackDuration"));
    }

    /** "01:02:03" / "45:45" → 毫秒；"NOT_IMPLEMENTED" 或缺失 → -1。 */
    static long parseDlnaTime(String text) {
        if (text == null) return -1;
        String t = text.trim();
        if (t.isEmpty() || "NOT_IMPLEMENTED".equalsIgnoreCase(t)) return -1;
        try {
            String[] parts = t.split(":");
            long h = 0, m, s;
            if (parts.length == 3) {
                h = Long.parseLong(parts[0]); m = Long.parseLong(parts[1]); s = Long.parseLong(fractionHead(parts[2]));
            } else if (parts.length == 2) {
                m = Long.parseLong(parts[0]); s = Long.parseLong(fractionHead(parts[1]));
            } else {
                return -1;
            }
            return (h * 3600 + m * 60 + s) * 1000L;
        } catch (NumberFormatException bad) {
            return -1;
        }
    }

    private static String fractionHead(String part) {
        int dot = part.indexOf('.');
        return dot >= 0 ? part.substring(0, dot) : part;
    }

    static int parseVolume(String xml) {
        String v = tagText(xml, "CurrentVolume");
        if (v == null) return -1;
        try {
            return Integer.parseInt(v.trim());
        } catch (NumberFormatException bad) {
            return -1;
        }
    }

    static String parseUpnpErrorCode(String xml) {
        String code = tagText(xml, "errorCode");
        if (code != null) return code.trim();
        Matcher m = Pattern.compile("UPnPError[^>]*code=\"([0-9]+)\"").matcher(xml == null ? "" : xml);
        return m.find() ? m.group(1) : "";
    }

    static boolean isSoapFault(String xml, int httpStatus) {
        return httpStatus >= 400 || (xml != null && xml.contains("Fault"));
    }

    // ---------- 网络 ----------

    /**
     * 组播搜索并拉每台设备的描述，返回有 AVTransport 的可用设备（按 location 去重）。
     * 调用方应在后台线程执行；多播锁由调用方（Activity）在搜索期间持有。
     */
    static List<DlnaDevice.Info> discover(long timeoutMs) throws IOException {
        Map<String, DlnaSsdp.Response> found = new LinkedHashMap<>();
        long deadline = System.currentTimeMillis() + Math.max(500, timeoutMs);
        DatagramSocket socket = new DatagramSocket();
        try {
            socket.setSoTimeout(300);
            byte[] payload = DlnaSsdp.searchRequestBytes();
            InetAddress group = InetAddress.getByName(DlnaSsdp.MULTICAST_ADDRESS);
            // 组播一发，主搜索；同时向通用搜索词再发一发，覆盖只应答 ssdp:all 的老设备。
            socket.send(new DatagramPacket(payload, payload.length, group, DlnaSsdp.MULTICAST_PORT));
            while (System.currentTimeMillis() < deadline) {
                byte[] buf = new byte[4096];
                DatagramPacket packet = new DatagramPacket(buf, buf.length);
                try {
                    socket.receive(packet);
                } catch (SocketTimeoutException idle) {
                    // 周期性重发一次，慢启动的电视也能赶上这一轮。
                    if (System.currentTimeMillis() + 1000 < deadline) {
                        try { socket.send(new DatagramPacket(payload, payload.length, group, DlnaSsdp.MULTICAST_PORT)); }
                        catch (IOException ignored) { }
                    }
                    continue;
                }
                String raw = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.UTF_8);
                DlnaSsdp.Response response = DlnaSsdp.parseResponse(raw, packet.getAddress().getHostAddress());
                if (response == null) continue;
                if (response.st != null && !response.st.isEmpty()
                        && !"ssdp:all".equals(response.st) && !response.st.contains("MediaRenderer")
                        && !response.st.contains("AVTransport")) {
                    // 仍收下：部分设备 ST 写得很杂，最终以设备描述里有没有 AVTransport 为准。
                }
                found.put(response.location, response);
            }
        } finally {
            socket.close();
        }
        List<DlnaDevice.Info> devices = new ArrayList<>();
        for (DlnaSsdp.Response response : found.values()) {
            try {
                DlnaDevice.Info info = fetchDescription(response.location);
                if (info != null) devices.add(info);
            } catch (IOException ignored) {
                // 单台设备描述拉不到不影响其余设备；列表里不会出现它。
            }
        }
        return devices;
    }

    static DlnaDevice.Info fetchDescription(String location) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(location).openConnection();
        connection.setConnectTimeout(3000);
        connection.setReadTimeout(5000);
        connection.setRequestProperty("Accept", "text/xml,*/*");
        try {
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) throw new IOException("设备描述读取失败（HTTP " + status + "）");
            String xml = new String(readAll(connection.getInputStream(), 65536), StandardCharsets.UTF_8);
            return DlnaDevice.parseDescription(xml, location);
        } finally {
            connection.disconnect();
        }
    }

    /** 发一条 SOAP 控制；电视回 Fault 时把错误码翻成大白话抛给 UI。 */
    static String postSoap(String controlUrl, String serviceType, String action, String body) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(controlUrl).openConnection();
        connection.setConnectTimeout(3000);
        connection.setReadTimeout(8000);
        connection.setInstanceFollowRedirects(false);
        connection.setRequestMethod("POST");
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "text/xml; charset=\"utf-8\"");
        connection.setRequestProperty("SOAPACTION", DlnaSoap.soapAction(serviceType, action));
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        connection.setFixedLengthStreamingMode(bytes.length);
        try (java.io.OutputStream out = connection.getOutputStream()) {
            out.write(bytes);
        }
        int status = connection.getResponseCode();
        InputStream in = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
        String response = in == null ? "" : new String(readAll(in, 65536), StandardCharsets.UTF_8);
        connection.disconnect();
        if (isSoapFault(response, status)) {
            String code = parseUpnpErrorCode(response);
            throw new IOException(faultMessage(code, action));
        }
        return response;
    }

    static String faultMessage(String code, String action) {
        if ("714".equals(code)) return "电视说：当前状态下不能这样操作（比如还没开始播放就快进）。";
        if ("701".equals(code)) return "电视说：这个参数它不认。";
        if ("501".equals(code)) return "电视不支持这个操作。";
        if ("402".equals(code)) return "电视说：地址无效，换一条线路或重新投屏试试。";
        if ("712".equals(code) || "713".equals(code)) return "电视不支持这个格式，可能播不了这一集。";
        if (code != null && !code.isEmpty()) return "电视返回错误码 " + code + "，这一集可能播不了。";
        return "电视没有接受这个操作，请确认电视还开着并连在同一个 Wi-Fi。";
    }

    static byte[] readAll(InputStream in, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) != -1) {
            if (out.size() + n > limit) throw new IOException("响应过大");
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }
}
