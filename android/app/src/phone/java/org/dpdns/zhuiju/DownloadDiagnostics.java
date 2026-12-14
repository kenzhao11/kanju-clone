package org.dpdns.zhuiju;

import android.util.Log;
import java.net.URL;

/** Deliberately never accepts URL strings, headers, error bodies or throwable messages. */
final class DownloadDiagnostics {
    private DownloadDiagnostics() { }
    static void event(String phase,URL url,int status,String kind){
        // Logging must never break a transfer (also allows existing plain-JVM parser tests).
        try{Log.w("ApuDownload","phase="+phase+" host="+DownloadAddressPolicy.safeHost(url)+" status="+status+" cause="+kind);}catch(RuntimeException unavailableLogger){ /* android.jar JVM stub or unavailable logging */ }
    }
    static void failure(String phase,URL url,Throwable error){
        Throwable cause=error;for(int i=0;i<8&&cause.getCause()!=null;i++)cause=cause.getCause();
        event(phase,url,-1,cause.getClass().getSimpleName());
    }
    static String message(Throwable error){
        Throwable cause=error;for(int i=0;i<8&&cause.getCause()!=null;i++)cause=cause.getCause();
        String text=cause.getMessage();
        if(text!=null&&(text.startsWith("线路暂时不可用")||text.startsWith("片源服务器返回")||text.startsWith("分片下载失败")))return text.replaceAll("[\\r\\n]"," ");
        if(cause instanceof java.net.SocketTimeoutException)return "下载连接超时，请重试";
        if(cause instanceof java.net.UnknownHostException)return "下载主机无法连接，请重试";
        if(cause instanceof IllegalArgumentException)return "下载资源不符合安全或媒体格式要求";
        if(cause instanceof java.io.IOException)return "下载网络中断，请重试";
        return "下载失败，请重试";
    }
}
