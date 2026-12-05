package org.dpdns.zhuiju;

import android.content.Context;
import android.webkit.CookieManager;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/** Resolves episode sources only through the site's own verified playback endpoint. */
public final class PhoneDownloadResolver {
    private PhoneDownloadResolver() { }
    interface ConnectionFactory { HttpURLConnection open(URL url) throws Exception; }
    private static volatile ConnectionFactory testConnectionFactory;
    static void setTestConnectionFactory(ConnectionFactory factory) { testConnectionFactory=factory; }
    public static JSONObject validateResolution(String showId,String epKey,String json) {
        if(showId==null||showId.trim().isEmpty()||epKey==null||!epKey.matches("[0-9]{1,9}"))return rejectResolution("invalid_request");
        if(json==null)return rejectResolution("invalid_response");
        if(json.getBytes(StandardCharsets.UTF_8).length>65536)return rejectResolution("response_too_large");
        try {
            JSONObject source=new JSONObject(json);
            if(!showId.equals(source.optString("showId")))return rejectResolution("show_id_mismatch");
            if(Integer.parseInt(epKey)!=source.optInt("idx",-1))return rejectResolution("idx_mismatch");
            if(!source.optBoolean("verified",false))return rejectResolution("unverified");
            String kind=source.optString("kind"), url=source.optString("url");
            if(!"hls".equals(kind))return rejectResolution("unsupported_kind");
            if(!PhoneDownloadQueue.isValidUrl(url,kind))return rejectResolution("invalid_url");
            try{DownloadAddressPolicy.host(new URL(url));}catch(Exception invalidUrl){return rejectResolution("invalid_url");}
            JSONObject item=new JSONObject();item.put("showId",showId);item.put("epKey",epKey);item.put("verified",true);item.put("kind",kind);item.put("url",url);return item;
        } catch(Exception invalid){return rejectResolution("invalid_response");}
    }
    private static JSONObject rejectResolution(String reason){
        // Only fixed reason codes enter logs; never response bodies, signed URLs or cookies.
        try{DownloadDiagnostics.event("resolve-validation",new URL("https://zhuiju.dpdns.org/api/play"),-1,reason);}catch(java.net.MalformedURLException impossible){throw new AssertionError(impossible);}
        return null;
    }
    public static JSONObject resolve(Context context,String showId,String epKey,String line,String title,String label,String referer) throws Exception {
        String address="https://zhuiju.dpdns.org/api/play?show="+URLEncoder.encode(showId,"UTF-8")+"&ep="+URLEncoder.encode(epKey,"UTF-8")+(line==null||line.isEmpty()?"":"&line="+URLEncoder.encode(line,"UTF-8"));
        ConnectionFactory factory=testConnectionFactory;
        HttpURLConnection connection=factory==null?(HttpURLConnection)new URL(address).openConnection():factory.open(new URL(address));
        try {
            connection.setConnectTimeout(12000);connection.setReadTimeout(20000);connection.setInstanceFollowRedirects(false);connection.setRequestMethod("GET");connection.setRequestProperty("Accept","application/json");
            String cookies=CookieManager.getInstance().getCookie("https://zhuiju.dpdns.org/");if(cookies!=null)connection.setRequestProperty("Cookie",cookies);
            connection.setRequestProperty("Referer",referer==null||referer.isEmpty()?"https://zhuiju.dpdns.org/":referer);
            int status=connection.getResponseCode();if(status!=200){DownloadDiagnostics.event("resolve-http",new URL(address),status,"http-error");throw new IllegalStateException(status>=500?"线路暂时不可用（HTTP "+status+"）":"片源解析失败（HTTP "+status+"）");}
            ByteArrayOutputStream out=new ByteArrayOutputStream();try(InputStream in=connection.getInputStream()){byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1){if(out.size()+n>65536){rejectResolution("response_too_large");throw new IllegalStateException("解析响应过大");}out.write(b,0,n);}}
            JSONObject verified=validateResolution(showId,epKey,out.toString(StandardCharsets.UTF_8.name()));if(verified==null)throw new IllegalStateException("片源未通过站内验证或已过期");
            verified.put("title",title==null?"":title);verified.put("epLabel",label==null?"":label);return verified;
        } catch(Exception error){DownloadDiagnostics.failure("resolve",new URL(address),error);throw error;} finally {connection.disconnect();}
    }
}
