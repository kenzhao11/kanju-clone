package org.dpdns.zhuiju;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.URL;
import java.util.List;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/** Keeps the cancellation observer contract while validating the exact DNS addresses OkHttp uses. */
final class HlsHttpConnection extends HttpURLConnection {
    private static final OkHttpClient CLIENT=new OkHttpClient.Builder().proxy(Proxy.NO_PROXY)
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .dns(name->{List<InetAddress> addresses=okhttp3.Dns.SYSTEM.lookup(name);try{URL target=new URL("https://"+name+"/");for(InetAddress address:addresses)DownloadAddressPolicy.publicAddress(target,address);}catch(java.net.MalformedURLException invalid){throw new java.net.UnknownHostException("Invalid host");}return addresses;}).build();
    private volatile Call call;
    private Response response;
    private volatile boolean cancelled;
    private final java.util.Map<String,String> headers=new java.util.LinkedHashMap<>();
    HlsHttpConnection(URL url){super(url);}
    @Override public void setRequestProperty(String key,String value){headers.put(key,value);}
    @Override public synchronized void connect()throws IOException{
        if(response!=null)return;
        DownloadAddressPolicy.host(url);
        OkHttpClient client=CLIENT.newBuilder().connectTimeout(getConnectTimeout(),TimeUnit.MILLISECONDS)
                .readTimeout(getReadTimeout(),TimeUnit.MILLISECONDS).build();
        Request.Builder request=new Request.Builder().url(url);for(java.util.Map.Entry<String,String> h:headers.entrySet())request.header(h.getKey(),h.getValue());
        Call next=client.newCall(request.build());call=next;if(cancelled)next.cancel();
        response=next.execute();connected=true;
    }
    @Override public int getResponseCode()throws IOException{connect();return response.code();}
    @Override public String getHeaderField(String key){try{connect();return response.header(key);}catch(IOException error){return null;}}
    @Override public InputStream getInputStream()throws IOException{connect();if(response.body()==null)throw new IOException("Empty HTTP body");return response.body().byteStream();}
    @Override public void disconnect(){cancelled=true;Call current=call;if(current!=null)current.cancel();Response currentResponse=response;if(currentResponse!=null)currentResponse.close();}
    @Override public boolean usingProxy(){return false;}
}
