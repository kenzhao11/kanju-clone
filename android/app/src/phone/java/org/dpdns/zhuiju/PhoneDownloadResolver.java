package org.dpdns.zhuiju;

import android.content.Context;
import android.webkit.CookieManager;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.URL;
import java.net.UnknownHostException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** Resolves episode sources only through the site's own verified playback endpoint. */
public final class PhoneDownloadResolver {
    private PhoneDownloadResolver() { }
    interface ConnectionFactory { HttpURLConnection open(URL url) throws Exception; }
    private static volatile ConnectionFactory testConnectionFactory;
    static void setTestConnectionFactory(ConnectionFactory factory) { testConnectionFactory=factory; }
    /** DNS 答案里混入非公网地址时抛出：与普通解析失败（断网）区分，探针据此判明确拒绝走 strict。 */
    static final class DeniedAddressException extends UnknownHostException {
        DeniedAddressException(String host) { super(host); }
    }
    private static volatile okhttp3.Dns testProbeFallbackDns;
    static void setTestProbeFallbackDns(okhttp3.Dns dns) { testProbeFallbackDns=dns; }
    /** 只解析一次、逐个校验公网性后把同一批地址原样交给连接器：连接不再二次解析，rebinding 改答内网在连接前即被拒。
     *  TLS 主机名校验保留 OkHttp 默认（不设置自定义 hostnameVerifier）：套接字连校验过的 IP，证书仍按原域名验。 */
    static okhttp3.Dns validatingDns(okhttp3.Dns fallback) {
        return name -> {
            java.util.List<InetAddress> addresses=fallback.lookup(name);
            URL target;
            try{target=new URL("https://"+name+"/");}catch(Exception invalid){throw new UnknownHostException(name);}
            for(InetAddress address:addresses){
                try{DownloadAddressPolicy.publicAddress(target,address);}
                catch(IllegalArgumentException denied){throw new DeniedAddressException(name);}
            }
            return addresses;
        };
    }
    private static boolean causedByDeniedAddress(Throwable error) {
        for(Throwable cause=error;cause!=null;cause=cause.getCause())if(cause instanceof DeniedAddressException)return true;
        return false;
    }
    public static JSONObject validateResolution(String showId,String epKey,String json) {
        if(showId==null||showId.trim().isEmpty()||epKey==null||!epKey.matches("[0-9]{1,9}"))return rejectResolution("invalid_request");
        if(json==null)return rejectResolution("invalid_response");
        if(json.getBytes(StandardCharsets.UTF_8).length>65536)return rejectResolution("response_too_large");
        try {
            JSONObject source=new JSONObject(json);
            if(!showId.equals(source.optString("showId")))return rejectResolution("show_id_mismatch");
            if(Integer.parseInt(epKey)!=source.optInt("idx",-1))return rejectResolution("idx_mismatch");
            // 对齐 iOS build31：后端「先回答、后校验」，verified:false 只是还没验完，不再硬拒；
            // 防串集只认 showId/idx/kind/https/无用户名密码，verified 真值记进条目供探针判断。
            boolean verified=source.optBoolean("verified",false);
            String kind=source.optString("kind"), url=source.optString("url");
            if(!"hls".equals(kind)&&!"mp4".equals(kind))return rejectResolution("unsupported_kind");
            if(!PhoneDownloadQueue.isValidUrl(url,kind))return rejectResolution("invalid_url");
            try{if("zhuiju.dpdns.org".equalsIgnoreCase(new URL(url).getHost()))return rejectResolution("invalid_url");}catch(Exception invalidUrl){return rejectResolution("invalid_url");} // 站点页面 URL 不是媒体流（对齐 iOS isPageUrl 的意图）
            try{DownloadAddressPolicy.host(new URL(url));}catch(Exception invalidUrl){return rejectResolution("invalid_url");}
            // 与 iOS resolveEpisodeUrl 一致：链接本身是 .m3u8 清单时按 HLS 路由（kind 误报 mp4 也照此归一）。
            String effectiveKind=kind;
            try{String path=new URL(url).getPath();if(path!=null&&path.toLowerCase(java.util.Locale.ROOT).matches(".*\\.(m3u8|m3u)$"))effectiveKind="hls";}catch(Exception ignored){}
            JSONObject item=new JSONObject();item.put("showId",showId);item.put("epKey",epKey);item.put("verified",verified);item.put("kind",effectiveKind);item.put("url",url);return item;
        } catch(Exception invalid){return rejectResolution("invalid_response");}
    }
    private static JSONObject rejectResolution(String reason){
        // Only fixed reason codes enter logs; never response bodies, signed URLs or cookies.
        try{DownloadDiagnostics.event("resolve-validation",new URL("https://zhuiju.dpdns.org/api/play"),-1,reason);}catch(java.net.MalformedURLException impossible){throw new AssertionError(impossible);}
        return null;
    }
    private static JSONObject fetchValidatedPlay(String showId,String epKey,String line,String referer,boolean strict) throws Exception {
        String address="https://zhuiju.dpdns.org/api/play?show="+URLEncoder.encode(showId,"UTF-8")+"&ep="+URLEncoder.encode(epKey,"UTF-8")+(line==null||line.isEmpty()?"":"&line="+URLEncoder.encode(line,"UTF-8"))+(strict?"&strict=1":"");
        ConnectionFactory factory=testConnectionFactory;
        HttpURLConnection connection=factory==null?(HttpURLConnection)new URL(address).openConnection():factory.open(new URL(address));
        try {
            connection.setConnectTimeout(12000);connection.setReadTimeout(20000);connection.setInstanceFollowRedirects(false);connection.setRequestMethod("GET");connection.setRequestProperty("Accept","application/json");
            String cookies=CookieManager.getInstance().getCookie("https://zhuiju.dpdns.org/");if(cookies!=null)connection.setRequestProperty("Cookie",cookies);
            connection.setRequestProperty("Referer",referer==null||referer.isEmpty()?"https://zhuiju.dpdns.org/":referer);
            int status=connection.getResponseCode();if(status!=200){DownloadDiagnostics.event("resolve-http",new URL(address),status,"http-error");throw new IllegalStateException(status>=500?"线路暂时不可用（HTTP "+status+"）":"片源解析失败（HTTP "+status+"）");}
            ByteArrayOutputStream out=new ByteArrayOutputStream();try(InputStream in=connection.getInputStream()){byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1){if(out.size()+n>65536){rejectResolution("response_too_large");throw new IllegalStateException("解析响应过大");}out.write(b,0,n);}}
            return validateResolution(showId,epKey,out.toString(StandardCharsets.UTF_8.name()));
        } finally {connection.disconnect();}
    }
    /** 探针语义照 iOS probeTentativeUrl：明确被拒（402/403/404，或 HLS 清单取不到/#EXTM3U 缺失）返回 FALSE；
     *  能取到返回 TRUE；其余（302 无 Location、网络抛错）返回 null，按原地址入队交给原生下载判定。
     *  重定向手动逐跳跟随（最多 5 跳）：每跳先过 DownloadAddressPolicy.host（HTTPS/公网域名/默认端口/
     *  无用户信息）；生产路径用 OkHttp 探针，DNS 只解析一次并把校验过的同一批地址直接交给连接器
     *  （validatingDns），不再预查后由 HttpURLConnection 独立二次解析，杜绝rebinding TOCTOU；
     *  DNS 答案含非公网地址时连接根本不发出、判 FALSE 走 strict（不开启任何自动重定向）。 */
    private static final class ProbeHop {
        final int status;final String location;final byte[] body;
        ProbeHop(int status,String location,byte[] body){this.status=status;this.location=location;this.body=body;}
    }
    private static ProbeHop executeProbeHop(URL url,boolean hls) throws Exception {
        okhttp3.Dns fallback=testProbeFallbackDns;
        ConnectionFactory factory=testConnectionFactory;
        if(fallback==null&&factory!=null){
            HttpURLConnection connection=factory.open(url);
            try{
                connection.setConnectTimeout(10000);connection.setReadTimeout(15000);connection.setInstanceFollowRedirects(false);
                if(!hls)connection.setRequestProperty("Range","bytes=0-0");
                int status=connection.getResponseCode();
                byte[] body=new byte[0];
                if(hls&&status>=200&&status<300){
                    ByteArrayOutputStream out=new ByteArrayOutputStream();try(InputStream in=connection.getInputStream()){byte[] b=new byte[2048];int n;while(out.size()<8192&&(n=in.read(b))!=-1){out.write(b,0,Math.min(n,8192-out.size()));}}body=out.toByteArray();
                }
                return new ProbeHop(status,connection.getHeaderField("Location"),body);
            }finally{connection.disconnect();}
        }
        okhttp3.OkHttpClient client=new okhttp3.OkHttpClient.Builder().proxy(Proxy.NO_PROXY)
                .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
                .dns(validatingDns(fallback!=null?fallback:okhttp3.Dns.SYSTEM))
                .connectTimeout(10,java.util.concurrent.TimeUnit.SECONDS).readTimeout(15,java.util.concurrent.TimeUnit.SECONDS).build();
        okhttp3.Request.Builder request=new okhttp3.Request.Builder().url(url);
        if(!hls)request.header("Range","bytes=0-0");
        try(okhttp3.Response response=client.newCall(request.build()).execute()){
            byte[] body=new byte[0];
            if(hls&&response.code()>=200&&response.code()<300&&response.body()!=null){
                ByteArrayOutputStream out=new ByteArrayOutputStream();try(InputStream in=response.body().byteStream()){byte[] b=new byte[2048];int n;while(out.size()<8192&&(n=in.read(b))!=-1){out.write(b,0,Math.min(n,8192-out.size()));}}body=out.toByteArray();
            }
            return new ProbeHop(response.code(),response.header("Location"),body);
        }
    }
    private static Boolean probeTentativeUrl(String urlStr,String kind) {
        boolean hls="hls".equals(kind);
        URL current;
        try{current=new URL(urlStr);}catch(Exception invalid){return null;}
        for(int hop=0;hop<=5;hop++){
            try{DownloadAddressPolicy.host(current);}catch(IllegalArgumentException denied){return Boolean.FALSE;}
            ProbeHop result;
            try{result=executeProbeHop(current,hls);}
            catch(Exception probeFailure){return causedByDeniedAddress(probeFailure)?Boolean.FALSE:null;}
            int status=result.status;
            if(status==301||status==303||status==307||status==308||status==302){
                String location=result.location;
                if(location==null||location.trim().isEmpty())return hls?Boolean.FALSE:null;
                if(hop>=5)return Boolean.FALSE;
                try{current=new URL(current,location.trim());}catch(Exception invalid){return null;}
                continue;
            }
            if(status==402||status==403||status==404)return Boolean.FALSE;
            if(hls){
                if(status<200||status>=300)return Boolean.FALSE;
                return new String(result.body,StandardCharsets.UTF_8).contains("#EXTM3U")?Boolean.TRUE:Boolean.FALSE;
            }
            return (status==200||status==206)?Boolean.TRUE:null;
        }
        return Boolean.FALSE;
    }
    private static JSONArray fetchDownloadLines(String showId,String epKey,String referer) throws Exception {
        String address="https://zhuiju.dpdns.org/api/lines?show="+URLEncoder.encode(showId,"UTF-8")+"&ep="+URLEncoder.encode(epKey,"UTF-8");
        ConnectionFactory factory=testConnectionFactory;
        HttpURLConnection connection=factory==null?(HttpURLConnection)new URL(address).openConnection():factory.open(new URL(address));
        try {
            connection.setConnectTimeout(12000);connection.setReadTimeout(20000);connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("GET");connection.setRequestProperty("Accept","application/json");
            connection.setRequestProperty("Referer",referer==null||referer.isEmpty()?"https://zhuiju.dpdns.org/":referer);
            String cookies=CookieManager.getInstance().getCookie("https://zhuiju.dpdns.org/");if(cookies!=null)connection.setRequestProperty("Cookie",cookies);
            if(connection.getResponseCode()!=200)return new JSONArray();
            ByteArrayOutputStream out=new ByteArrayOutputStream();try(InputStream in=connection.getInputStream()){byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1){if(out.size()+n>65536)throw new IllegalStateException("线路列表过大");out.write(b,0,n);}}
            JSONObject body=new JSONObject(out.toString(StandardCharsets.UTF_8.name()));
            return body.optJSONArray("options")==null?new JSONArray():body.optJSONArray("options");
        } finally {connection.disconnect();}
    }

    public static JSONObject resolveBestForDownload(Context context,String showId,String epKey,String fallbackLine,String title,String label,String referer) throws Exception {
        JSONArray returned=fetchDownloadLines(showId,epKey,referer);
        List<JSONObject> lines=PhoneDownloadLinePolicy.ordered(returned);
        if(lines.isEmpty() && fallbackLine!=null && !fallbackLine.trim().isEmpty()) {
            JSONObject resolved=resolve(context,showId,epKey,fallbackLine.trim(),title,label,referer);
            resolved.put("line",fallbackLine.trim());resolved.put("lineLabel",fallbackLine.trim());return resolved;
        }
        List<String> failures=new ArrayList<>();
        for(JSONObject option:lines){
            String line=option.optString("lineKey",option.optString("provider",""));
            String lineLabel=option.optString("label",line);
            if(line.isEmpty())continue;
            try {
                JSONObject resolved=resolve(context,showId,epKey,line,title,label,referer);
                resolved.put("line",line);resolved.put("lineLabel",lineLabel);return resolved;
            } catch(Exception failed){failures.add(lineLabel+"："+(failed.getMessage()==null?"解析失败":failed.getMessage()));}
        }
        throw new IllegalStateException(failures.isEmpty()?"本集暂无可下载线路":"本集暂无可下载线路；试过线路："+String.join("；",failures));
    }

    public static JSONObject resolve(Context context,String showId,String epKey,String line,String title,String label,String referer) throws Exception {
        try {
            JSONObject resolved=fetchValidatedPlay(showId,epKey,line,referer,false);
            if(resolved==null)throw new IllegalStateException("片源未通过站内验证或已过期");
            if(!resolved.optBoolean("verified",false)){
                if(Boolean.FALSE.equals(probeTentativeUrl(resolved.getString("url"),resolved.getString("kind")))){
                    // 未校验片源下载时被拒：带 strict=1 重新解析一次（只一次，不循环），仍校验不过就按失败收尾。
                    JSONObject strictResolved=fetchValidatedPlay(showId,epKey,line,referer,true);
                    if(strictResolved==null)throw new IllegalStateException("片源严格解析未通过校验");
                    resolved=strictResolved;
                }
            }
            resolved.put("title",title==null?"":title);resolved.put("epLabel",label==null?"":label);return resolved;
        } catch(Exception error){DownloadDiagnostics.failure("resolve",new URL("https://zhuiju.dpdns.org/api/play"),error);throw error;}
    }
}
