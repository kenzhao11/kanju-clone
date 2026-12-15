package org.dpdns.zhuiju;

import static org.junit.Assert.*;

import org.junit.Test;

public class DlnaProtocolTest {
    @Test public void parsesSsdpMediaRendererResponseHeadersCaseInsensitively() {
        String raw = "HTTP/1.1 200 OK\r\n"
                + "CACHE-CONTROL: max-age=1800\r\n"
                + "EXT:\r\n"
                + "Location: http://192.168.1.20:49152/description.xml\r\n"
                + "ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n"
                + "USN: uuid:renderer-1::urn:schemas-upnp-org:device:MediaRenderer:1\r\n"
                + "SERVER: Linux/4.9 UPnP/1.0 Macast/1.0\r\n\r\n";
        DlnaSsdp.Response parsed = DlnaSsdp.parseResponse(raw, "192.168.1.20");
        assertNotNull(parsed);
        assertEquals("http://192.168.1.20:49152/description.xml", parsed.location);
        assertEquals("urn:schemas-upnp-org:device:MediaRenderer:1", parsed.st);
        assertEquals("uuid:renderer-1::urn:schemas-upnp-org:device:MediaRenderer:1", parsed.usn);
        assertEquals("192.168.1.20", parsed.address);
        assertNull("非 200 响应必须丢弃", DlnaSsdp.parseResponse("HTTP/1.1 404 Not Found\r\nLocation: http://x/\r\n\r\n", "x"));
        assertNull("没有 Location 的响应不可用", DlnaSsdp.parseResponse("HTTP/1.1 200 OK\r\nST: x\r\n\r\n", "x"));
    }

    @Test public void parsesDeviceDescriptionFriendlyNameAndControlUrls() {
        String xml = "<?xml version=\"1.0\"?><root xmlns=\"urn:schemas-upnp-org:device-1-0\">"
                + "<device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>"
                + "<friendlyName>客厅的小米电视</friendlyName><manufacturer>Xiaomi</manufacturer><modelName>MiTV</modelName>"
                + "<serviceList>"
                + "<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><serviceId>urn:upnp-org:serviceId:AVTransport</serviceId><controlURL>/upnp/control/avt</controlURL></service>"
                + "<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><serviceId>urn:upnp-org:serviceId:RenderingControl</serviceId><controlURL>control/rc</controlURL></service>"
                + "</serviceList></device></root>";
        DlnaDevice.Info info = DlnaDevice.parseDescription(xml, "http://192.168.1.20:49152/description.xml");
        assertNotNull(info);
        assertEquals("客厅的小米电视", info.name);
        assertEquals("Xiaomi", info.manufacturer);
        assertEquals("MiTV", info.model);
        assertEquals("urn:schemas-upnp-org:device:MediaRenderer:1", info.type);
        assertEquals("http://192.168.1.20:49152/upnp/control/avt", info.avTransportControlUrl);
        assertEquals("http://192.168.1.20:49152/control/rc", info.renderingControlControlUrl);
        assertEquals("urn:schemas-upnp-org:service:AVTransport:1", info.avTransportServiceType);
        assertEquals("urn:schemas-upnp-org:service:RenderingControl:1", info.renderingControlServiceType);
    }

    @Test public void buildsAvTransportAndRenderingControlSoapActions() {
        String uri = "http://192.168.1.5:8080/cast/token/第1集.mp4?x=1&y=2";
        String metadata = DlnaSoap.videoMetadata("剧 & <第1集>", "video/mp4", uri);
        String setUri = DlnaSoap.setAvTransportUri(uri, metadata);
        assertTrue(setUri.contains("<u:SetAVTransportURI xmlns:u=\"urn:schemas-upnp-org:service:AVTransport:1\">"));
        assertTrue(setUri.contains("<InstanceID>0</InstanceID>"));
        assertTrue("URI 与元数据都要做 XML 转义", setUri.contains("&amp;y=2"));
        assertTrue(setUri.contains("&amp;lt;第1集&amp;gt;")); // 元数据是字符串字段：DIDL 转义后再整体转义，电视解一层后得到安全的标题文本；原始嵌套会丢 <res>
        assertTrue(setUri.contains("CurrentURIMetaData"));
        assertTrue(DlnaSoap.play().contains("<u:Play"));
        assertTrue(DlnaSoap.play().contains("<Speed>1</Speed>"));
        assertTrue(DlnaSoap.pause().contains("<u:Pause"));
        assertTrue(DlnaSoap.stop().contains("<u:Stop"));
        String seek = DlnaSoap.seek(3723000);
        assertTrue(seek.contains("<u:Seek"));
        assertTrue(seek.contains("<Unit>REL_TIME</Unit>"));
        assertTrue("1:02:03 要按 DLNA HH:MM:SS 传", seek.contains("<Target>01:02:03</Target>"));
        String volume = DlnaSoap.setVolume(37);
        assertTrue(volume.contains("urn:schemas-upnp-org:service:RenderingControl:1"));
        assertTrue(volume.contains("<Channel>Master</Channel>"));
        assertTrue(volume.contains("<DesiredVolume>37</DesiredVolume>"));
        assertEquals("\"urn:schemas-upnp-org:service:AVTransport:1#Play\"", DlnaSoap.soapAction("urn:schemas-upnp-org:service:AVTransport:1", "Play"));
    }

    @Test public void parsesTransportPositionDurationAndVolumeResponses() {
        String transport = "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><u:GetTransportInfoResponse xmlns:u=\"urn:schemas-upnp-org:service:AVTransport:1\"><CurrentTransportState>PLAYING</CurrentTransportState></u:GetTransportInfoResponse></s:Body></s:Envelope>";
        assertEquals("PLAYING", DlnaClient.parseTransportState(transport));
        String position = "<s:Envelope><s:Body><u:GetPositionInfoResponse><TrackDuration>00:45:45</TrackDuration><RelTime>00:03:06</RelTime></u:GetPositionInfoResponse></s:Body></s:Envelope>";
        assertEquals(186000L, DlnaClient.parsePositionMs(position));
        assertEquals(2745000L, DlnaClient.parseDurationMs(position));
        assertEquals(3723000L, DlnaClient.parseDlnaTime("01:02:03"));
        assertEquals(-1L, DlnaClient.parseDlnaTime("NOT_IMPLEMENTED"));
        String volume = "<s:Envelope><s:Body><u:GetVolumeResponse><CurrentVolume>42</CurrentVolume></u:GetVolumeResponse></s:Body></s:Envelope>";
        assertEquals(42, DlnaClient.parseVolume(volume));
        assertEquals("714", DlnaClient.parseUpnpErrorCode("<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>714</errorCode></UPnPError></detail></s:Fault></s:Body></s:Envelope>"));
    }
    @Test public void postSoapSendsActionHeaderAndBodyAndParsesPositionReply() throws Exception {
        java.net.ServerSocket server = new java.net.ServerSocket(0);
        String[] captured = new String[2];
        Thread thread = new Thread(() -> {
            try {
                java.net.Socket socket = server.accept();
                java.io.InputStream in = socket.getInputStream();
                java.io.ByteArrayOutputStream raw = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                String head = "";
                while (!head.endsWith("\r\n\r\n")) {
                    int n = in.read(buf);
                    if (n < 0) break;
                    raw.write(buf, 0, n);
                    head = new String(raw.toByteArray(), java.nio.charset.StandardCharsets.UTF_8);
                    if (head.contains("\r\n\r\n")) break;
                }
                int bodyStart = head.indexOf("\r\n\r\n") + 4;
                int contentLength = 0;
                for (String line : head.split("\r\n")) {
                    if (line.toLowerCase(java.util.Locale.ROOT).startsWith("content-length:")) {
                        contentLength = Integer.parseInt(line.substring("content-length:".length()).trim());
                    }
                }
                while (raw.size() - bodyStart < contentLength) {
                    int n = in.read(buf);
                    if (n < 0) break;
                    raw.write(buf, 0, n);
                }
                String request = new String(raw.toByteArray(), java.nio.charset.StandardCharsets.UTF_8);
                captured[0] = request;
                captured[1] = request.substring(bodyStart);
                String xml = "<s:Envelope><s:Body><u:GetPositionInfoResponse>"
                        + "<TrackDuration>00:45:45</TrackDuration><RelTime>00:03:06</RelTime>"
                        + "</u:GetPositionInfoResponse></s:Body></s:Envelope>";
                byte[] body = xml.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                String reply = "HTTP/1.1 200 OK\r\nContent-Type: text/xml; charset=utf-8\r\nContent-Length: "
                        + body.length + "\r\nConnection: close\r\n\r\n";
                java.io.OutputStream out = socket.getOutputStream();
                out.write(reply.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                out.write(body);
                out.flush();
                socket.close();
            } catch (Exception ignored) { }
        });
        thread.setDaemon(true);
        thread.start();
        try {
            String reply = DlnaClient.postSoap("http://127.0.0.1:" + server.getLocalPort() + "/upnp/control/avt",
                    DlnaSoap.AV_TRANSPORT, "GetPositionInfo", DlnaSoap.getPositionInfo());
            thread.join(5000);
            assertNotNull("假电视必须收到请求（头）", captured[0]);
            assertTrue("必须带 SOAPACTION 头: " + captured[0],
                    captured[0].toLowerCase(java.util.Locale.ROOT).contains("soapaction:")
                            && captured[0].contains("AVTransport:1#GetPositionInfo"));
            assertTrue("正文必须是 GetPositionInfo: " + captured[1], captured[1] != null && captured[1].contains("<u:GetPositionInfo"));
            assertEquals(186000L, DlnaClient.parsePositionMs(reply));
        } finally {
            server.close();
        }
    }
}
