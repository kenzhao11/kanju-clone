package org.dpdns.zhuiju;

import android.content.Context;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** Phone-only downloader that packages verified HLS as a private, locally-addressable playlist. */
public final class HlsDownloadEngine {
    static final class Segment {
        final long sequence, rangeLength, rangeOffset, mapOffset, mapLength;
        final double duration;
        final URL url, keyUrl, mapUrl;
        final byte[] explicitIv;
        Segment(long sequence, double duration, URL url, URL keyUrl, byte[] explicitIv, URL mapUrl, long mapOffset, long mapLength, long rangeLength, long rangeOffset) {
            this.sequence=sequence; this.duration=duration; this.url=url; this.keyUrl=keyUrl; this.explicitIv=explicitIv;
            this.mapUrl=mapUrl; this.mapOffset=mapOffset; this.mapLength=mapLength; this.rangeLength=rangeLength; this.rangeOffset=rangeOffset;
        }
    }
    private static final class Range { long length, offset; }
    interface ResourceFetcher { byte[] fetch(URL url, Long offset, Long length) throws Exception; }
    interface Validity { boolean isValid(); }
    interface Progress { void update(long received,long total); }
    private static volatile ResourceFetcher testFetcher;
    static void setTestFetcher(ResourceFetcher fetcher) { testFetcher=fetcher; }
    private HlsDownloadEngine() { }

    static URL resource(URL base, String raw) throws Exception {
        URL resolved = new URL(base, raw.trim());
        if (!"https".equalsIgnoreCase(resolved.getProtocol()) || resolved.getUserInfo()!=null || resolved.getRef()!=null)
            throw new IllegalArgumentException("HLS 子资源必须使用 HTTPS");
        boolean sameOrigin=resolved.getProtocol().equalsIgnoreCase(base.getProtocol())
                && resolved.getHost().equalsIgnoreCase(base.getHost()) && resolved.getPort()==base.getPort();
        if (sameOrigin && resolved.getQuery()==null && base.getQuery()!=null) {
            String path=resolved.getPath(); String query=base.getQuery();
            resolved=new URL(resolved.getProtocol(),resolved.getHost(),resolved.getPort(),path+"?"+query);
        }
        return resolved;
    }
    static URL selectVariant(URL masterUrl, String text) throws Exception {
        String[] lines=text.split("\\r?\\n"); long bestBandwidth=-1,bestArea=-1; String best=null;
        for(int i=0;i<lines.length;i++) if(lines[i].startsWith("#EXT-X-STREAM-INF:")) {
            String attrs=lines[i].substring(lines[i].indexOf(':')+1); long bandwidth=attributeLong(attrs,"BANDWIDTH",0), area=0;
            String resolution=attribute(attrs,"RESOLUTION"); if(resolution!=null&&resolution.matches("[0-9]+x[0-9]+")){String[] pair=resolution.split("x");area=Long.parseLong(pair[0])*Long.parseLong(pair[1]);}
            int j=i+1;while(j<lines.length&&lines[j].trim().isEmpty())j++;
            if(j<lines.length&&!lines[j].startsWith("#")&&(bandwidth>bestBandwidth||bandwidth==bestBandwidth&&area>bestArea)){bestBandwidth=bandwidth;bestArea=area;best=lines[j].trim();}
        }
        if(best==null) throw new IllegalArgumentException("主清单没有可用变体"); return resource(masterUrl,best);
    }
    static List<Segment> parseMediaPlaylist(URL playlist, String text) throws Exception {
        if(text.length()>2*1024*1024)throw new IllegalArgumentException("HLS 清单超过大小限制");
        List<Segment> out=new ArrayList<>(); long seq=0,mediaSeq=0,rangeLen=0,rangeOffset=-1,priorEnd=0,mapOffset=0,mapLength=0; double duration=0; URL key=null,map=null; byte[] iv=null; boolean sawHeader=false;
        String[] lines=text.split("\\r?\\n");
        for(int i=0;i<lines.length;i++) { String line=lines[i].trim();if(line.isEmpty())continue;
            if(line.equals("#EXTM3U")){sawHeader=true;continue;}
            if(line.startsWith("#EXT-X-MEDIA-SEQUENCE:")){mediaSeq=Long.parseLong(line.substring(line.indexOf(':')+1).trim());seq=mediaSeq;continue;}
            if(line.startsWith("#EXT-X-KEY:")){String attrs=line.substring(line.indexOf(':')+1);String method=attribute(attrs,"METHOD");if("NONE".equals(method)){key=null;iv=null;}else if("AES-128".equals(method)){key=resource(playlist,attribute(attrs,"URI"));String raw=attribute(attrs,"IV");iv=raw==null?null:hex(raw);}else throw new IllegalArgumentException("不支持的 HLS 加密方式: "+method);continue;}
            if(line.startsWith("#EXT-X-MAP:")){String attrs=line.substring(line.indexOf(':')+1);map=resource(playlist,attribute(attrs,"URI"));String value=attribute(attrs,"BYTERANGE");if(value!=null){Range r=range(value,0);mapLength=r.length;mapOffset=r.offset;}continue;}
            if(line.startsWith("#EXT-X-BYTERANGE:")){Range r=range(line.substring(line.indexOf(':')+1),priorEnd);rangeLen=r.length;rangeOffset=r.offset;priorEnd=r.offset+r.length;continue;}
            if(line.startsWith("#EXTINF:")){String raw=line.substring(line.indexOf(':')+1).split(",",2)[0].trim();try{duration=Double.parseDouble(raw);}catch(NumberFormatException e){throw new IllegalArgumentException("无效 EXTINF 时长",e);}if(duration<=0)throw new IllegalArgumentException("无效 EXTINF 时长");continue;}
            if(line.startsWith("#EXT"))continue;
            URL url=resource(playlist,line);out.add(new Segment(seq++,duration,url,key,iv,map,mapOffset,mapLength,rangeLen,rangeOffset));duration=0;rangeLen=0;rangeOffset=-1;
        }
        if(!sawHeader||out.isEmpty())throw new IllegalArgumentException("无效或空的 HLS 媒体清单");return out;
    }
    private static Range range(String value,long defaultOffset){try{String[] p=value.trim().split("@",2);Range r=new Range();r.length=Long.parseLong(p[0]);r.offset=p.length==2?Long.parseLong(p[1]):defaultOffset;if(r.length<=0||r.offset<0)throw new IllegalArgumentException("无效 BYTERANGE");return r;}catch(NumberFormatException e){throw new IllegalArgumentException("无效 BYTERANGE",e);}}
    private static String attribute(String attrs,String key){java.util.regex.Matcher m=java.util.regex.Pattern.compile("(?:^|,)\\s*"+key+"=(?:\\\"([^\\\"]*)\\\"|([^,]*))").matcher(attrs);return m.find()?(m.group(1)!=null?m.group(1):m.group(2).trim()):null;}
    private static long attributeLong(String attrs,String key,long fallback){try{String v=attribute(attrs,key);return v==null?fallback:Long.parseLong(v);}catch(Exception e){return fallback;}}
    private static byte[] hex(String value){if(!value.startsWith("0x")||value.length()>34||value.length()%2!=0)throw new IllegalArgumentException("无效 AES IV");byte[] b=new byte[(value.length()-2)/2];for(int i=0;i<b.length;i++)b[i]=(byte)Integer.parseInt(value.substring(2+i*2,4+i*2),16);return b;}

    static File download(Context context, PhoneDownloadQueue queue, JSONObject task, Validity valid, Progress progress) throws Exception {
        URL master=new URL(task.getString("url"));byte[] masterBytes=fetch(master,null,null);String text=new String(masterBytes,StandardCharsets.UTF_8);URL media=master;
        if(text.contains("#EXT-X-STREAM-INF:")){media=selectVariant(master,text);text=new String(fetch(media,null,null),StandardCharsets.UTF_8);}
        List<Segment> segments=parseMediaPlaylist(media,text);File root=new File(context.getFilesDir(),"Downloads"),bundle=new File(root,"hls-"+task.getString("id")),tmp=new File(root,".hls-"+task.getString("id")+"-"+task.getLong("generation"));
        if(!root.exists()&&!root.mkdirs())throw new IllegalStateException("无法创建下载目录");if(tmp.exists())deleteTree(tmp);if(!tmp.mkdirs())throw new IllegalStateException("无法创建 HLS 临时目录");
        ExecutorService pool=Executors.newFixedThreadPool(4);List<Future<?>> futures=new ArrayList<>();java.util.concurrent.atomic.AtomicLong received=new java.util.concurrent.atomic.AtomicLong();
        try {
            if(segments.get(0).mapUrl!=null)writeBytes(new File(tmp,"init.bin"),fetch(segments.get(0).mapUrl,segments.get(0).mapLength>0?segments.get(0).mapOffset:null,segments.get(0).mapLength>0?segments.get(0).mapLength:null));
            final File finalTmp=tmp;
            for(int i=0;i<segments.size();i++){final int index=i;Segment s=segments.get(i);futures.add(pool.submit(()->{try{if(!valid.isValid())throw new InterruptedException("下载已停止");byte[] bytes=fetchRetry(s.url,s.rangeOffset>=0?s.rangeOffset:null,s.rangeLength>0?s.rangeLength:null);received.addAndGet(bytes.length);if(s.keyUrl!=null){byte[] keyBytes=fetchRetry(s.keyUrl,null,null);if(keyBytes.length!=16)throw new IllegalStateException("AES-128 密钥长度错误");bytes=decrypt(bytes,keyBytes,s.explicitIv==null?sequenceIv(s.sequence):s.explicitIv);}writeBytes(new File(finalTmp,String.format(java.util.Locale.ROOT,"segment-%06d.bin",index)),bytes);progress.update(received.get(),(long)segments.size());}catch(Exception e){throw new RuntimeException(e);}}));}
            for(Future<?> f:futures)f.get();if(!valid.isValid())throw new InterruptedException("下载已停止");
            int targetDuration=1;for(Segment segment:segments)targetDuration=Math.max(targetDuration,(int)Math.ceil(segment.duration));StringBuilder local=new StringBuilder("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:").append(targetDuration).append("\n#EXT-X-MEDIA-SEQUENCE:0\n");
            if(segments.get(0).mapUrl!=null)local.append("#EXT-X-MAP:URI=\"init.bin\"\n");
            for(int i=0;i<segments.size();i++){local.append("#EXTINF:").append(java.lang.String.format(java.util.Locale.ROOT,"%.3f",segments.get(i).duration)).append(",\nsegment-").append(String.format(java.util.Locale.ROOT,"%06d",i)).append(".bin\n");}local.append("#EXT-X-ENDLIST\n");
            writeBytes(new File(tmp,"index.m3u8"),local.toString().getBytes(StandardCharsets.UTF_8));
            if(bundle.exists())deleteTree(bundle);if(!tmp.renameTo(bundle))throw new IllegalStateException("无法提交 HLS 离线包");return new File(bundle,"index.m3u8");
        } catch(Exception e){for(Future<?> f:futures)f.cancel(true);deleteTree(tmp);throw e;} finally{pool.shutdownNow();pool.awaitTermination(5,TimeUnit.SECONDS);}
    }
    private static byte[] fetchRetry(URL url,Long offset,Long length)throws Exception{Exception last=null;for(int i=0;i<4;i++){try{return fetch(url,offset,length);}catch(Exception e){last=e;}}throw last;}
    private static byte[] fetch(URL url,Long offset,Long length)throws Exception{ResourceFetcher injected=testFetcher;if(injected!=null)return injected.fetch(url,offset,length);if(!"https".equalsIgnoreCase(url.getProtocol()))throw new IllegalArgumentException("仅允许 HTTPS");HttpURLConnection c=(HttpURLConnection)url.openConnection();try{c.setConnectTimeout(15000);c.setReadTimeout(30000);c.setInstanceFollowRedirects(false);if(offset!=null)c.setRequestProperty("Range","bytes="+offset+"-"+(length==null?"":(offset+length-1)));int status=c.getResponseCode();if(offset!=null){if(status!=206)throw new IllegalStateException("Range 请求未返回 206");String cr=c.getHeaderField("Content-Range");if(cr==null||!cr.startsWith("bytes "+offset+"-"))throw new IllegalStateException("Content-Range 不匹配");}else if(status<200||status>=300)throw new IllegalStateException("片源返回 "+status);int max=32*1024*1024;ByteArrayOutputStream out=new ByteArrayOutputStream();try(InputStream in=c.getInputStream()){byte[] b=new byte[32768];int n;while((n=in.read(b))!=-1){if(out.size()+n>max)throw new IllegalStateException("HLS 资源超过大小限制");out.write(b,0,n);}}if(length!=null&&out.size()!=length)throw new IllegalStateException("Range 内容长度不匹配");return out.toByteArray();}finally{c.disconnect();}}
    static byte[] decrypt(byte[] encrypted,byte[] key,byte[] iv)throws Exception{Cipher cipher=Cipher.getInstance("AES/CBC/PKCS5Padding");cipher.init(Cipher.DECRYPT_MODE,new SecretKeySpec(key,"AES"),new IvParameterSpec(iv));return cipher.doFinal(encrypted);}
    private static byte[] sequenceIv(long n){byte[] iv=new byte[16];for(int i=15;i>=8;i--){iv[i]=(byte)n;n>>>=8;}return iv;}
    private static void writeBytes(File f,byte[] b)throws Exception{try(FileOutputStream out=new FileOutputStream(f)){out.write(b);out.getFD().sync();}}
    private static void deleteTree(File f){if(f.isDirectory()){File[] children=f.listFiles();if(children!=null)for(File c:children)deleteTree(c);}f.delete();}
}
