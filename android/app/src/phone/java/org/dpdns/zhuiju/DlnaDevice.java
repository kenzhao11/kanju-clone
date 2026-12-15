package org.dpdns.zhuiju;

import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 电视/盒子/电脑接收端（MediaRenderer）的设备描述解析：<device> 内的名字与控制地址。 */
final class DlnaDevice {
    private DlnaDevice() { }

    static final class Info {
        final String name;
        final String manufacturer;
        final String model;
        final String type;
        final String location;
        final String avTransportControlUrl;
        final String renderingControlControlUrl;
        final String avTransportServiceType;
        final String renderingControlServiceType;

        Info(String name, String manufacturer, String model, String type, String location,
             String avTransportControlUrl, String renderingControlControlUrl,
             String avTransportServiceType, String renderingControlServiceType) {
            this.name = name;
            this.manufacturer = manufacturer;
            this.model = model;
            this.type = type;
            this.location = location;
            this.avTransportControlUrl = avTransportControlUrl;
            this.renderingControlControlUrl = renderingControlControlUrl;
            this.avTransportServiceType = avTransportServiceType;
            this.renderingControlServiceType = renderingControlServiceType;
        }

        /** 列表里展示的名字：真实名优先，实在没有就用厂商/类型兜底，绝不显示空白行。 */
        String displayName() {
            if (name != null && !name.trim().isEmpty()) return name.trim();
            if (manufacturer != null && !manufacturer.trim().isEmpty()) return manufacturer.trim();
            return "电视/播放设备";
        }

        String displayType() {
            StringBuilder sb = new StringBuilder();
            if (manufacturer != null && !manufacturer.trim().isEmpty()) sb.append(manufacturer.trim());
            if (type != null && !type.trim().isEmpty()) {
                if (sb.length() > 0) sb.append(" · ");
                sb.append(type.trim());
            }
            return sb.toString();
        }
    }

    /**
     * 解析设备描述 XML。命名空间前缀不固定（有的带 <device>、有的带 <xxx:device>），
     * 用「任意 service 块内按 serviceType 配对 controlURL」的方式抽两者，相对地址按
     * location 的基准目录拼成绝对地址。没有 AVTransport 控制地址的设备不可用（返回 null）。
     */
    static Info parseDescription(String xml, String location) {
        if (xml == null || xml.isEmpty() || location == null || location.isEmpty()) return null;
        String name = firstTagText(xml, "friendlyName");
        String manufacturer = firstTagText(xml, "manufacturer");
        String model = firstTagText(xml, "modelName");
        String type = firstTagText(xml, "deviceType");
        String avtUrl = null, rcUrl = null, avtType = null, rcType = null;
        // 每个 <service>…</service> 块里配对 serviceType 与 controlURL。
        Matcher services = Pattern.compile("<[^>]*:?service[ >].*?</[^>]*:?service>", Pattern.DOTALL)
                .matcher(xml);
        while (services.find()) {
            String block = services.group();
            String serviceType = firstTagText(block, "serviceType");
            String control = firstTagText(block, "controlURL");
            if (serviceType == null || control == null) continue;
            if (serviceType.contains("AVTransport") && avtUrl == null) {
                avtType = serviceType;
                avtUrl = resolve(location, control);
            } else if (serviceType.contains("RenderingControl") && rcUrl == null) {
                rcType = serviceType;
                rcUrl = resolve(location, control);
            }
        }
        if (avtUrl == null) return null;
        return new Info(name == null ? "" : name, manufacturer == null ? "" : manufacturer,
                model == null ? "" : model, type == null ? "" : type, location, avtUrl, rcUrl,
                avtType == null ? "" : avtType, rcType == null ? "" : rcType);
    }

    static String resolve(String base, String ref) {
        try {
            return new URL(new URL(base), ref.trim()).toString();
        } catch (Exception e) {
            return ref == null ? "" : ref.trim();
        }
    }

    /** 取第一个 <任意前缀:tag>…</tag> 的文本并做 XML 实体解码；找不到返回 null。 */
    static String firstTagText(String xml, String tag) {
        Matcher m = Pattern.compile("<[^>]*:?" + Pattern.quote(tag) + "[^>]*>(.*?)</[^>]*:?" + Pattern.quote(tag) + ">",
                Pattern.DOTALL).matcher(xml);
        if (!m.find()) return null;
        return unescape(m.group(1).trim());
    }

    static String unescape(String text) {
        if (text == null) return null;
        return text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
                .replace("&apos;", "'").replace("&#39;", "'").replace("&amp;", "&");
    }

    static String escapeXml(String text) {
        if (text == null) return "";
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\"", "&quot;").replace("'", "&apos;");
    }
}
