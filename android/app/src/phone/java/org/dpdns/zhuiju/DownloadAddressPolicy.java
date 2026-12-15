package org.dpdns.zhuiju;

import com.google.common.net.InternetDomainName;
import java.net.IDN;
import java.net.InetAddress;
import java.net.URL;
import java.util.Locale;

/** Phone HLS policy; PSL includes private suffixes so hosted tenants cannot share trust. */
final class DownloadAddressPolicy {
    private DownloadAddressPolicy() { }
    static String host(URL url) {
        String host;
        try{host=IDN.toASCII(url.getHost()).toLowerCase(Locale.ROOT);}catch(IllegalArgumentException invalid){throw denied(url,"拒绝非法域名或IP地址");}
        if(host.endsWith("."))host=host.substring(0,host.length()-1);
        if(!"https".equalsIgnoreCase(url.getProtocol()) || url.getUserInfo()!=null || url.getRef()!=null
                || url.getPort()!=-1 && url.getPort()!=443 || host.isEmpty()
                || host.indexOf(':')>=0 || host.matches("[0-9.]+") || host.matches("(?i)0x[0-9a-f]+")
                || !host.matches("[a-z0-9.-]+") || host.contains(".."))
            throw denied(url,"HLS 子资源必须使用 HTTPS 公网域名及默认端口");
        for(String suffix:new String[]{"localhost","local","internal","lan","home","test","invalid","onion"})
            if(host.equals(suffix)||host.endsWith("."+suffix))throw denied(url,"拒绝非公网主机");
        if(host.indexOf('.')<0)throw denied(url,"拒绝非公网主机");
        return host;
    }
    static String site(String host) {
        InternetDomainName domain=InternetDomainName.from(host);
        // Existing .example test fixtures have no PSL suffix. They may only match exact hosts.
        return domain.isUnderPublicSuffix()?domain.topPrivateDomain().toString():host;
    }
    static void child(URL base,URL child) {
        // 对齐 iOS：分片/密钥允许跨域，只要求子资源自身是 https 公网域名默认端口、无用户信息；
        // 内网/回环拦截与 Clash fake-IP 放行仍由 host()/publicAddress() 把关。
        host(child);
    }
    static void publicAddress(URL url,InetAddress address) {
        // HTTPS domain validation precedes DNS: allow Clash fake-IP 198.18/15 only
        // as a domain's resolved address; literal-IP URLs still fail host(url).
        host(url);
        {
            byte[] b=address.getAddress();boolean blocked=address.isAnyLocalAddress()||address.isLoopbackAddress()||address.isLinkLocalAddress()||address.isSiteLocalAddress()||address.isMulticastAddress();
            if(b.length==4){int a=b[0]&255,c=b[1]&255,d=b[2]&255,e=b[3]&255;blocked|=a==0||a==100&&c>=64&&c<=127||a==192&&(c==0&&(d==0&&e!=9&&e!=10||d==2)||c==88&&d==99)||a==198&&c==51&&d==100||a==203&&c==0&&d==113||a>=224;}
            else {blocked|=(b[0]&0xe0)!=0x20 || (b[0]&255)==0x20&&(b[1]&255)==0x01&&(b[2]&255)==0x0d&&(b[3]&255)==0xb8;}
            if(blocked)throw denied(url,"拒绝非公网网络地址");
        }
    }
    static IllegalArgumentException denied(URL url,String reason){DownloadDiagnostics.event("policy",url,-1,"rejected");return new IllegalArgumentException(reason+"（主机 "+safeHost(url)+"）");}
    static String safeHost(URL url){return url==null?"unknown":url.getHost().replaceAll("[^a-zA-Z0-9.:-]","_");}
}
