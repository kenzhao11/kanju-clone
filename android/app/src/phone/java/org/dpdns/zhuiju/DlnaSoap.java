package org.dpdns.zhuiju;

import java.util.Locale;

/** DLNA AVTransport / RenderingControl 的 SOAP 拼装（纯字符串，可单测）。 */
final class DlnaSoap {
    private DlnaSoap() { }

    static final String AV_TRANSPORT = "urn:schemas-upnp-org:service:AVTransport:1";
    static final String RENDERING_CONTROL = "urn:schemas-upnp-org:service:RenderingControl:1";

    static String soapAction(String serviceType, String action) {
        return "\"" + serviceType + "#" + action + "\"";
    }

    private static String envelope(String serviceType, String action, String body) {
        return "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
                + "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" "
                + "s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\">"
                + "<s:Body><u:" + action + " xmlns:u=\"" + serviceType + "\">"
                + body
                + "</u:" + action + "></s:Body></s:Envelope>";
    }

    /** DIDL-Lite 元数据：电视靠标题与协议信息识别格式，只暴露当前这一集。 */
    static String videoMetadata(String title, String mime, String uri) {
        String safeMime = mime == null || mime.isEmpty() ? "video/mp4" : mime;
        String safeTitle = title == null || title.trim().isEmpty() ? "视频" : title.trim();
        return "<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" "
                + "xmlns:dc=\"http://purl.org/dc/elements/1.1/\" "
                + "xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\">"
                + "<item id=\"0\" parentID=\"-1\" restricted=\"1\">"
                + "<dc:title>" + DlnaDevice.escapeXml(safeTitle) + "</dc:title>"
                + "<upnp:class>object.item.videoItem</upnp:class>"
                + "<res protocolInfo=\"http-get:*:" + DlnaDevice.escapeXml(safeMime) + ":*\">"
                + DlnaDevice.escapeXml(uri == null ? "" : uri)
                + "</res></item></DIDL-Lite>";
    }

    static String setAvTransportUri(String uri, String metadata) {
        return envelope(AV_TRANSPORT, "SetAVTransportURI",
                "<InstanceID>0</InstanceID>"
                        + "<CurrentURI>" + DlnaDevice.escapeXml(uri) + "</CurrentURI>"
                        + "<CurrentURIMetaData>" + DlnaDevice.escapeXml(metadata) + "</CurrentURIMetaData>");
    }

    static String play() {
        return envelope(AV_TRANSPORT, "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
    }

    static String pause() {
        return envelope(AV_TRANSPORT, "Pause", "<InstanceID>0</InstanceID>");
    }

    static String stop() {
        return envelope(AV_TRANSPORT, "Stop", "<InstanceID>0</InstanceID>");
    }

    static String seek(long positionMs) {
        return envelope(AV_TRANSPORT, "Seek",
                "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>" + formatDlnaTime(positionMs) + "</Target>");
    }

    static String getTransportInfo() {
        return envelope(AV_TRANSPORT, "GetTransportInfo", "<InstanceID>0</InstanceID>");
    }

    static String getPositionInfo() {
        return envelope(AV_TRANSPORT, "GetPositionInfo", "<InstanceID>0</InstanceID>");
    }

    static String setVolume(int volume) {
        int v = Math.max(0, Math.min(100, volume));
        return envelope(RENDERING_CONTROL, "SetVolume",
                "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>" + v + "</DesiredVolume>");
    }

    static String getVolume() {
        return envelope(RENDERING_CONTROL, "GetVolume", "<InstanceID>0</InstanceID><Channel>Master</Channel>");
    }

    /** 毫秒 → DLNA 的 HH:MM:SS（小时至少两位）。 */
    static String formatDlnaTime(long ms) {
        long totalSeconds = Math.max(0, ms) / 1000;
        long h = totalSeconds / 3600;
        long m = (totalSeconds % 3600) / 60;
        long s = totalSeconds % 60;
        return String.format(Locale.ROOT, "%02d:%02d:%02d", h, m, s);
    }
}
