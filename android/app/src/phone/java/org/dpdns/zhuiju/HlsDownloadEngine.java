package org.dpdns.zhuiju;

import android.content.Context;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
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
    /** 单片重试耗尽的标记：外层据此把失败原因收成 iOS 同款句式「分片下载失败（…），已重试 3 次」。 */
    private static final class SegmentFailure extends Exception { SegmentFailure(Throwable cause) { super(cause); } }
    interface ResourceFetcher { byte[] fetch(URL url, Long offset, Long length) throws Exception; }
    interface Validity { boolean isValid(); }
    interface ConnectionObserver { void opened(HttpURLConnection connection); void closed(HttpURLConnection connection); }
    interface Progress { void update(long received,long total); }
    private static volatile ResourceFetcher testFetcher;
    private static volatile ConnectionObserver testConnectionObserver;
    private static volatile ConnectionFactory testConnectionFactory;
    interface ConnectionFactory { HttpURLConnection open(URL url)throws Exception; }
    static void setTestFetcher(ResourceFetcher fetcher) { testFetcher=fetcher; }
    static void setTestConnectionObserver(ConnectionObserver observer){testConnectionObserver=observer;}
    static void setTestConnectionFactory(ConnectionFactory factory){testConnectionFactory=factory;}
    private HlsDownloadEngine() { }
    static void validateRangeForTest(int status,String contentRange,long offset,long length,long expectedTotal){
        if(status!=206)throw new IllegalArgumentException("Range 请求必须返回 206");
        if(offset<0||length<=0||offset>Long.MAX_VALUE-length||expectedTotal<=0||offset+length>expectedTotal)throw new IllegalArgumentException("Content-Range 长度或总量无效");
        java.util.regex.Matcher m=java.util.regex.Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)").matcher(contentRange==null?"":contentRange);
        if(!m.matches()||Long.parseLong(m.group(1))!=offset||Long.parseLong(m.group(2))!=offset+length-1||Long.parseLong(m.group(3))!=expectedTotal)throw new IllegalArgumentException("Content-Range 不匹配");
    }
    static byte[] fetchForTest(URL url,Validity valid)throws Exception{return fetchRetry(url,null,null,null,valid,PhoneMediaHeaders.FALLBACK_USER_AGENT);}
    static byte[] fetchRangeForTest(URL url,long offset,long length)throws Exception{return fetchRetry(url,offset,length,null,()->true,PhoneMediaHeaders.FALLBACK_USER_AGENT);}

    static URL resource(URL base, String raw) throws Exception {
        URL resolved = new URL(base, raw.trim());
        DownloadAddressPolicy.child(base,resolved);
        if (resolved.getHost().equalsIgnoreCase(base.getHost()) && resolved.getQuery()==null && base.getQuery()!=null) {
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
        List<Segment> out=new ArrayList<>(); long seq=0,mediaSeq=0,rangeLen=0,rangeOffset=-1,priorEnd=0,mapOffset=0,mapLength=0; String priorRangeUri=null; double duration=0; URL key=null,map=null; byte[] iv=null; boolean sawHeader=false,mapSeen=false;
        String[] lines=text.split("\\r?\\n");
        for(int i=0;i<lines.length;i++) { String line=lines[i].trim();if(line.isEmpty())continue;
            if(line.equals("#EXTM3U")){sawHeader=true;continue;}
            if(line.startsWith("#EXT-X-MEDIA-SEQUENCE:")){mediaSeq=Long.parseLong(line.substring(line.indexOf(':')+1).trim());seq=mediaSeq;continue;}
            if(line.startsWith("#EXT-X-KEY:")){String attrs=line.substring(line.indexOf(':')+1);String method=attribute(attrs,"METHOD"),format=attribute(attrs,"KEYFORMAT");if(format!=null&&!"identity".equals(format))throw new IllegalArgumentException("不支持的 HLS KEYFORMAT: "+format);if("NONE".equals(method)){key=null;iv=null;}else if("AES-128".equals(method)){key=resource(playlist,attribute(attrs,"URI"));String raw=attribute(attrs,"IV");iv=raw==null?null:hex(raw);}else throw new IllegalArgumentException("不支持的 HLS 加密方式: "+method);continue;}
            if(line.startsWith("#EXT-X-MAP:")){String attrs=line.substring(line.indexOf(':')+1);URL nextMap=resource(playlist,attribute(attrs,"URI"));long nextOffset=0,nextLength=0;String value=attribute(attrs,"BYTERANGE");if(value!=null){Range r=range(value,0);nextLength=r.length;nextOffset=r.offset;}if(mapSeen&&(!nextMap.equals(map)||nextOffset!=mapOffset||nextLength!=mapLength))throw new IllegalArgumentException("不支持 HLS 初始化段切换");map=nextMap;mapOffset=nextOffset;mapLength=nextLength;mapSeen=true;continue;}
            if(line.equals("#EXT-X-DISCONTINUITY")||line.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE:"))continue;
            if(line.startsWith("#EXT-X-BYTERANGE:")){String value=line.substring(line.indexOf(':')+1);String[] pair=value.trim().split("@",2);try{rangeLen=Long.parseLong(pair[0]);if(rangeLen<=0)throw new NumberFormatException();rangeOffset=pair.length==2?Long.parseLong(pair[1]):-1;if(rangeOffset< -1)throw new NumberFormatException();}catch(NumberFormatException e){throw new IllegalArgumentException("无效 BYTERANGE",e);}continue;}
            if(line.startsWith("#EXT-X-PART:")||line.startsWith("#EXT-X-PRELOAD-HINT:")||line.startsWith("#EXT-X-SKIP:")||line.startsWith("#EXT-X-SESSION-KEY:"))throw new IllegalArgumentException("不支持的低延迟/增量 HLS 标签: "+line.substring(0,Math.min(32,line.length())));
            if(line.startsWith("#EXTINF:")){String raw=line.substring(line.indexOf(':')+1).split(",",2)[0].trim();try{duration=Double.parseDouble(raw);}catch(NumberFormatException e){throw new IllegalArgumentException("无效 EXTINF 时长",e);}if(duration<=0)throw new IllegalArgumentException("无效 EXTINF 时长");continue;}
            if(line.startsWith("#EXT")){if(line.startsWith("#EXT-X-")){String tag=line.substring(0,line.indexOf(':')>0?line.indexOf(':'):line.length());if(!java.util.Arrays.asList("#EXT-X-VERSION","#EXT-X-TARGETDURATION","#EXT-X-PLAYLIST-TYPE","#EXT-X-ENDLIST","#EXT-X-DISCONTINUITY","#EXT-X-DISCONTINUITY-SEQUENCE","#EXT-X-INDEPENDENT-SEGMENTS","#EXT-X-START","#EXT-X-I-FRAMES-ONLY").contains(tag))throw new IllegalArgumentException("不支持的 HLS 标签: "+tag);}continue;}
            URL url=resource(playlist,line);if(rangeLen>0&&rangeOffset>=0&&rangeOffset>Long.MAX_VALUE-rangeLen)throw new IllegalArgumentException("BYTERANGE 溢出");if(rangeLen>0&&rangeOffset<0){if(priorRangeUri==null||!url.toString().equals(priorRangeUri))throw new IllegalArgumentException("BYTERANGE 缺少偏移且资源 URI 未连续");rangeOffset=priorEnd;}if(rangeLen>0&&rangeOffset>Long.MAX_VALUE-rangeLen)throw new IllegalArgumentException("BYTERANGE 溢出");out.add(new Segment(seq++,duration,url,key,iv,map,mapOffset,mapLength,rangeLen,rangeOffset));if(rangeLen>0){priorRangeUri=url.toString();priorEnd=rangeOffset+rangeLen;}duration=0;rangeLen=0;rangeOffset=-1;
        }
        if(!sawHeader||out.isEmpty())throw new IllegalArgumentException("无效或空的 HLS 媒体清单");return out;
    }
    private static Range range(String value,long defaultOffset){try{String[] p=value.trim().split("@",2);Range r=new Range();r.length=Long.parseLong(p[0]);r.offset=p.length==2?Long.parseLong(p[1]):defaultOffset;if(r.length<=0||r.offset<0||r.offset>Long.MAX_VALUE-r.length)throw new IllegalArgumentException("无效 BYTERANGE");return r;}catch(NumberFormatException e){throw new IllegalArgumentException("无效 BYTERANGE",e);}}
    private static String attribute(String attrs,String key){java.util.regex.Matcher m=java.util.regex.Pattern.compile("(?:^|,)\\s*"+key+"=(?:\\\"([^\\\"]*)\\\"|([^,]*))").matcher(attrs);return m.find()?(m.group(1)!=null?m.group(1):m.group(2).trim()):null;}
    private static long attributeLong(String attrs,String key,long fallback){try{String v=attribute(attrs,key);return v==null?fallback:Long.parseLong(v);}catch(Exception e){return fallback;}}
    private static byte[] hex(String value){if(value==null||!value.matches("0[xX][0-9a-fA-F]{1,32}"))throw new IllegalArgumentException("无效 AES IV");String digits=value.substring(2);byte[] b=new byte[16];int byteIndex=15;for(int end=digits.length();end>0;end-=2){int start=Math.max(0,end-2);b[byteIndex--]=(byte)Integer.parseInt(digits.substring(start,end),16);}return b;}

    static long bundleSize(File manifest){return manifest!=null&&manifest.isFile()?manifest.length():directorySize(manifest==null?null:manifest.getParentFile());}
    private static long directorySize(File file){if(file==null||!file.exists())return 0;if(file.isFile())return file.length();long sum=0;File[] children=file.listFiles();if(children!=null)for(File child:children)sum+=directorySize(child);return sum;}
    private static void requireValid(Validity valid)throws InterruptedException{if(valid!=null&&!valid.isValid())throw new InterruptedException("下载已停止");}
    static File download(Context context, PhoneDownloadQueue queue, JSONObject task, Validity valid, Progress progress, ConnectionObserver observer) throws Exception {
        URL master=new URL(task.getString("url"));DownloadAddressPolicy.host(master);String mediaUserAgent=PhoneMediaHeaders.userAgent(context);byte[] masterBytes=fetchRetry(master,null,null,observer,valid,mediaUserAgent);String text=new String(masterBytes,StandardCharsets.UTF_8);URL media=master;
        if(text.contains("#EXT-X-STREAM-INF:")){media=selectVariant(master,text);text=new String(fetchRetry(media,null,null,observer,valid,mediaUserAgent),StandardCharsets.UTF_8);}
        List<Segment> segments=parseMediaPlaylist(media,text);File root=new File(context.getFilesDir(),"Downloads"),bundle=new File(root,"hls-"+task.getString("id")),tmp=new File(root,".hls-"+task.getString("id")+".partial");
        if(!root.exists()&&!root.mkdirs())throw new IllegalStateException("无法创建下载目录");if(!tmp.exists()&&!tmp.mkdirs())throw new IllegalStateException("无法创建 HLS 临时目录");
        ExecutorService pool=Executors.newFixedThreadPool(4);List<Future<?>> futures=new ArrayList<>();java.util.concurrent.atomic.AtomicLong received=new java.util.concurrent.atomic.AtomicLong();
        try {
            if(segments.get(0).mapUrl!=null){File mapFile=new File(tmp,"init.mp4"),mapMetadata=new File(tmp,"init.meta");String mapIdentity=mapIdentity(segments.get(0));if(!mapFile.isFile()||!mapMetadata.isFile()||!cacheMatches(mapFile,mapMetadata,mapIdentity)){byte[] mapBytes=fetchRetry(segments.get(0).mapUrl,segments.get(0).mapLength>0?segments.get(0).mapOffset:null,segments.get(0).mapLength>0?segments.get(0).mapLength:null,observer,valid,mediaUserAgent);requireValid(valid);if(segments.get(0).keyUrl!=null){if(segments.get(0).explicitIv==null)throw new IllegalArgumentException("加密 MAP 必须显式提供 IV");byte[] keyBytes=fetchRetry(segments.get(0).keyUrl,null,null,observer,valid,mediaUserAgent);requireValid(valid);mapBytes=decrypt(mapBytes,keyBytes,segments.get(0).explicitIv);}requireValid(valid);writeBytesAtomic(mapFile,mapBytes);writeBytesAtomic(mapMetadata,(mapIdentity+"\n"+sha256(mapBytes)).getBytes(StandardCharsets.UTF_8));}}
            final File finalTmp=tmp;
            for(int i=0;i<segments.size();i++){final int index=i;Segment s=segments.get(i);File cached=new File(finalTmp,segmentFileName(index,s.url));File metadata=new File(finalTmp,String.format(java.util.Locale.ROOT,"segment-%06d.meta",index));String identity=segmentIdentity(s);if(cached.isFile()&&metadata.isFile()&&cached.length()>0&&cacheMatches(cached,metadata,identity)){long cachedTotal=received.addAndGet(cached.length());progress.update(cachedTotal,(long)segments.size());continue;}futures.add(pool.submit(()->{try{if(!valid.isValid())throw new InterruptedException("下载已停止");byte[] bytes=fetchRetry(s.url,s.rangeOffset>=0?s.rangeOffset:null,s.rangeLength>0?s.rangeLength:null,observer,valid,mediaUserAgent);requireValid(valid);if(s.keyUrl!=null){byte[] keyBytes=fetchRetry(s.keyUrl,null,null,observer,valid,mediaUserAgent);requireValid(valid);if(keyBytes.length!=16)throw new IllegalStateException("AES-128 密钥长度错误");bytes=decrypt(bytes,keyBytes,s.explicitIv==null?sequenceIv(s.sequence):s.explicitIv);}requireValid(valid);File segmentFile=new File(finalTmp,segmentFileName(index,s.url));writeBytesAtomic(segmentFile,bytes);requireValid(valid);writeBytesAtomic(new File(finalTmp,String.format(java.util.Locale.ROOT,"segment-%06d.meta",index)),(segmentIdentity(s)+"\n"+sha256(bytes)).getBytes(StandardCharsets.UTF_8));long totalBytes=received.addAndGet(bytes.length);progress.update(totalBytes,(long)segments.size());}catch(Exception e){throw new RuntimeException(new SegmentFailure(e));}}));}
            for(Future<?> f:futures)f.get();if(!valid.isValid())throw new InterruptedException("下载已停止");
            requireValid(valid);
            // 对齐 iOS finalize：init + 分片按序合成单个文件（分片已解密落盘），不再生成本地清单包。
            String targetName=safeTargetName(task);
            File target=new File(root,targetName),staging=new File(root,".final-"+task.getString("id")+".tmp");
            FileOutputStream rawOut=new FileOutputStream(staging);
            try(java.io.BufferedOutputStream out=new java.io.BufferedOutputStream(rawOut,64*1024)){
                if(segments.get(0).mapUrl!=null){File initFile=new File(tmp,"init.mp4");if(initFile.isFile())copyInto(initFile,out);}
                for(int i=0;i<segments.size();i++){requireValid(valid);copyInto(new File(tmp,segmentFileName(i,segments.get(i).url)),out);}
                out.flush();rawOut.getFD().sync();
            }
            requireValid(valid);
            File remuxed=new File(root,".remux-"+task.getString("id")+".tmp");
            remuxPassthrough(staging, remuxed);
            if(!remuxed.isFile()||remuxed.length()<=0)throw new IllegalStateException("HLS 转封装输出为空");
            replaceCompletedFile(remuxed,target);
            if(staging.exists()&&!staging.delete())throw new IllegalStateException("无法清理转封装临时文件");
            deleteTree(tmp);
            if(bundle.exists())deleteTree(bundle);
            return target;
        } catch(Exception e){for(Future<?> f:futures)f.cancel(true);throw segmentFailureMessage(e);} finally{pool.shutdownNow();pool.awaitTermination(5,TimeUnit.SECONDS);}
    }
    private static byte[] fetchRetry(URL url,Long offset,Long length,ConnectionObserver observer,Validity valid,String userAgent)throws Exception{Exception last=null;for(int i=0;i<4;i++){if(valid!=null&&!valid.isValid())throw new InterruptedException("下载已停止");try{return fetch(url,offset,length,observer,userAgent);}catch(Exception e){DownloadDiagnostics.failure("hls-fetch",url,e);last=e;if(valid!=null&&!valid.isValid())throw new InterruptedException("下载已停止");}}throw last;}
    private static Exception segmentFailureMessage(Exception error){
        for(Throwable cause=error;cause!=null;cause=cause.getCause()){
            if(cause instanceof SegmentFailure){
                Throwable root=cause;while(root.getCause()!=null)root=root.getCause();
                String reason=root.getMessage()==null?root.getClass().getSimpleName():root.getMessage().replaceAll("[\\r\\n]"," ");
                return new IllegalStateException("分片下载失败（"+reason+"），已重试 3 次");
            }
        }
        return error;
    }
    private static void copyInto(File source,java.io.OutputStream out)throws Exception{try(InputStream in=new FileInputStream(source)){byte[] b=new byte[65536];int n;while((n=in.read(b))!=-1)out.write(b,0,n);}}
    interface RemuxReader {
        int trackCount();
        MediaFormat trackFormat(int index);
        void selectTrack(int index);
        int sampleTrackIndex();
        int readSample(java.nio.ByteBuffer buffer) throws Exception;
        long sampleTimeUs();
        int sampleFlags();
        boolean advance();
        void release();
    }
    interface RemuxWriter {
        int addTrack(MediaFormat format) throws Exception;
        void start() throws Exception;
        void writeSample(int track, java.nio.ByteBuffer buffer, android.media.MediaCodec.BufferInfo info) throws Exception;
        void stop();
        void release();
    }
    interface RemuxFactory {
        RemuxReader reader(File source) throws Exception;
        RemuxWriter writer(File target) throws Exception;
    }
    private static final RemuxFactory ANDROID_REMUX_FACTORY = new RemuxFactory() {
        @Override public RemuxReader reader(File source) throws Exception {
            MediaExtractor extractor = new MediaExtractor();
            extractor.setDataSource(source.getAbsolutePath());
            return new RemuxReader() {
                @Override public int trackCount() { return extractor.getTrackCount(); }
                @Override public MediaFormat trackFormat(int index) { return extractor.getTrackFormat(index); }
                @Override public void selectTrack(int index) { extractor.selectTrack(index); }
                @Override public int sampleTrackIndex() { return extractor.getSampleTrackIndex(); }
                @Override public int readSample(java.nio.ByteBuffer buffer) { return extractor.readSampleData(buffer, 0); }
                @Override public long sampleTimeUs() { return extractor.getSampleTime(); }
                @Override public int sampleFlags() { return extractor.getSampleFlags(); }
                @Override public boolean advance() { return extractor.advance(); }
                @Override public void release() { extractor.release(); }
            };
        }
        @Override public RemuxWriter writer(File target) throws Exception {
            MediaMuxer muxer = new MediaMuxer(target.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            return new RemuxWriter() {
                @Override public int addTrack(MediaFormat format) { return muxer.addTrack(format); }
                @Override public void start() { muxer.start(); }
                @Override public void writeSample(int track, java.nio.ByteBuffer buffer, android.media.MediaCodec.BufferInfo info) {
                    muxer.writeSampleData(track, buffer, info);
                }
                @Override public void stop() { try { muxer.stop(); } catch (RuntimeException ignored) { } }
                @Override public void release() { muxer.release(); }
            };
        }
    };
    private static volatile RemuxFactory remuxFactory = ANDROID_REMUX_FACTORY;
    static void setRemuxFactoryForTests(RemuxFactory factory) { remuxFactory = factory == null ? ANDROID_REMUX_FACTORY : factory; }
    private static boolean mediaTrack(MediaFormat format) {
        String mime = format.getString(MediaFormat.KEY_MIME);
        return mime != null && (mime.startsWith("audio/") || mime.startsWith("video/"));
    }
    static int remuxBufferCapacityForTest(int[] maxInputSizes) {
        int capacity = 1024 * 1024;
        for (int size : maxInputSizes) if (size > capacity) capacity = size;
        return capacity;
    }
    static void remuxPassthrough(File source, File target) throws Exception { remuxPassthrough(source, target, remuxFactory); }
    static void remuxAndReplace(File staging, File replacement, File target, RemuxFactory factory) throws Exception {
        remuxPassthrough(staging, replacement, factory);
        if (!replacement.isFile() || replacement.length() <= 0) throw new IllegalStateException("HLS 转封装输出为空");
        replaceCompletedFile(replacement, target);
    }
    private static final long MAX_TIMESTAMP_GAP_US = 2_000_000L;
    private static final long DEFAULT_VIDEO_SAMPLE_DURATION_US = 40_000L;
    private static final long DEFAULT_AUDIO_SAMPLE_DURATION_US = 23_000L;
    static long normalizeSampleTimeUs(long inputTimeUs, long lastInputTimeUs, long lastOutputTimeUs, long sampleDurationUs) {
        if (lastInputTimeUs < 0 || lastOutputTimeUs < 0) return Math.max(0, inputTimeUs);
        long inputDelta = inputTimeUs - lastInputTimeUs;
        if (inputDelta < 0) return lastOutputTimeUs + sampleDurationUs;
        if (inputDelta > MAX_TIMESTAMP_GAP_US) return lastOutputTimeUs + sampleDurationUs;
        return Math.max(lastOutputTimeUs + 1, lastOutputTimeUs + inputDelta);
    }
    private static long sampleDurationUs(MediaFormat format) {
        String mime = format.getString(MediaFormat.KEY_MIME);
        if (mime != null && mime.startsWith("video/") && format.containsKey(MediaFormat.KEY_FRAME_RATE)) {
            int frameRate = Math.max(1, format.getInteger(MediaFormat.KEY_FRAME_RATE));
            return 1_000_000L / frameRate;
        }
        return mime != null && mime.startsWith("audio/") ? DEFAULT_AUDIO_SAMPLE_DURATION_US : DEFAULT_VIDEO_SAMPLE_DURATION_US;
    }
    static void remuxPassthrough(File source, File target, RemuxFactory factory) throws Exception {
        RemuxReader reader = null;
        RemuxWriter writer = null;
        boolean writerStarted = false;
        try {
            reader = factory.reader(source);
            writer = factory.writer(target);
            int trackCount = reader.trackCount();
            int[] outputTracks = new int[trackCount];
            java.util.Arrays.fill(outputTracks, -1);
            int[] maxSizes = new int[trackCount];
            long[] sampleDurations = new long[trackCount];
            long[] lastInputTimes = new long[trackCount];
            long[] lastOutputTimes = new long[trackCount];
            java.util.Arrays.fill(lastInputTimes, -1);
            java.util.Arrays.fill(lastOutputTimes, -1);
            int mediaTrackCount = 0;
            for (int index = 0; index < trackCount; index++) {
                MediaFormat format = reader.trackFormat(index);
                if (!mediaTrack(format)) continue;
                outputTracks[index] = writer.addTrack(format);
                sampleDurations[index] = sampleDurationUs(format);
                mediaTrackCount++;
                if (format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) maxSizes[index] = format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE);
            }
            if (mediaTrackCount == 0) throw new IllegalStateException("HLS 转封装未找到音视频轨");
            writer.start();
            writerStarted = true;
            for (int index = 0; index < trackCount; index++) if (outputTracks[index] >= 0) reader.selectTrack(index);

            java.nio.ByteBuffer buffer = java.nio.ByteBuffer.allocate(remuxBufferCapacityForTest(maxSizes));
            android.media.MediaCodec.BufferInfo info = new android.media.MediaCodec.BufferInfo();
            while (true) {
                int sourceTrack = reader.sampleTrackIndex();
                if (sourceTrack < 0) break;
                buffer.clear();
                int size = reader.readSample(buffer);
                if (size < 0) break;
                long inputTime = Math.max(0, reader.sampleTimeUs());
                long outputTime = normalizeSampleTimeUs(inputTime, lastInputTimes[sourceTrack], lastOutputTimes[sourceTrack], sampleDurations[sourceTrack]);
                lastInputTimes[sourceTrack] = inputTime;
                lastOutputTimes[sourceTrack] = outputTime;
                info.offset = 0;
                info.size = size;
                info.presentationTimeUs = outputTime;
                info.flags = (reader.sampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0 ? android.media.MediaCodec.BUFFER_FLAG_KEY_FRAME : 0;
                writer.writeSample(outputTracks[sourceTrack], buffer, info);
                if (!reader.advance()) break;
            }
        } finally {
            if (writer != null) {
                if (writerStarted) writer.stop();
                writer.release();
            }
            if (reader != null) reader.release();
        }
    }
    private static void replaceCompletedFile(File replacement, File target) throws Exception {
        File backup = new File(target.getParentFile(), target.getName()+".old");
        if (backup.exists()&&!backup.delete()) throw new IllegalStateException("无法清理旧备份文件");
        boolean movedOld = target.exists() && target.renameTo(backup);
        try {
            if (!replacement.renameTo(target)) throw new IllegalStateException("无法提交转封装文件");
            if (backup.exists()&&!backup.delete()) throw new IllegalStateException("无法清理旧下载文件");
        } catch (Exception failure) {
            if (target.exists()) target.delete();
            if (movedOld && backup.exists()) backup.renameTo(target);
            throw failure;
        }
    }
    private static String safeTargetName(JSONObject task){
        String name="";
        try{name=task.optString("name","");}catch(Exception ignored){}
        name=name.replaceAll("[\\p{Cntrl}<>:\\\"/\\\\|?*]","_").replaceAll("\\s+"," ").trim();
        if(name.isEmpty()||name.equals(".")||name.equals(".."))name="episode.mp4";
        if(!name.toLowerCase(java.util.Locale.ROOT).endsWith(".mp4"))name=name+".mp4";
        return name;
    }
    private static HttpURLConnection monitorConnection(URL url)throws Exception{ConnectionFactory factory=testConnectionFactory;return factory==null?(HttpURLConnection)url.openConnection():factory.open(url);}
    private static long parseRangeTotal(String contentRange,long offset){java.util.regex.Matcher matcher=java.util.regex.Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)").matcher(contentRange==null?"":contentRange);if(!matcher.matches()||Long.parseLong(matcher.group(1))!=offset)throw new IllegalArgumentException("Content-Range 不匹配");return Long.parseLong(matcher.group(3));}
    private static byte[] fetch(URL url,Long offset,Long length,ConnectionObserver observer,String userAgent)throws Exception{ResourceFetcher injected=testFetcher;if(injected!=null){ConnectionObserver monitor=observer!=null?observer:testConnectionObserver;if(monitor!=null){HttpURLConnection connection=monitorConnection(url);monitor.opened(connection);try{return injected.fetch(url,offset,length);}finally{connection.disconnect();monitor.closed(connection);}}return injected.fetch(url,offset,length);}DownloadAddressPolicy.host(url);ConnectionFactory factory=testConnectionFactory;HttpURLConnection c=factory==null?new HlsHttpConnection(url):factory.open(url);if(observer!=null)observer.opened(c);try{PhoneMediaHeaders.apply(c,userAgent==null?PhoneMediaHeaders.FALLBACK_USER_AGENT:userAgent);c.setConnectTimeout(15000);c.setReadTimeout(30000);c.setInstanceFollowRedirects(false);if(offset!=null)c.setRequestProperty("Range","bytes="+offset+"-"+(length==null?"":(offset+length-1)));int status=c.getResponseCode();if(status<200||status>=300){DownloadDiagnostics.event("hls-http",url,status,"http-error");if(status>=500)throw new IllegalStateException("线路暂时不可用（HTTP "+status+"）");throw new IllegalStateException("片源服务器返回 "+status);}if(offset!=null){if(length==null||length<=0)throw new IllegalArgumentException("Range 长度必须明确");try{validateRangeForTest(status,c.getHeaderField("Content-Range"),offset,length,parseRangeTotal(c.getHeaderField("Content-Range"),offset));}catch(IllegalArgumentException invalid){DownloadDiagnostics.event("hls-range",url,status,"invalid-content-range");throw invalid;}}int max=32*1024*1024;ByteArrayOutputStream out=new ByteArrayOutputStream();try(InputStream in=c.getInputStream()){byte[] b=new byte[32768];int n;while((n=in.read(b))!=-1){if(out.size()+n>max)throw new IllegalStateException("HLS 资源超过大小限制");out.write(b,0,n);}}if(length!=null&&out.size()!=length){DownloadDiagnostics.event("hls-range",url,status,"invalid-body-length");throw new IllegalStateException("Range 内容长度不匹配");}return out.toByteArray();}finally{c.disconnect();if(observer!=null)observer.closed(c);}}
    static byte[] decrypt(byte[] encrypted,byte[] key,byte[] iv)throws Exception{Cipher cipher=Cipher.getInstance("AES/CBC/PKCS5Padding");cipher.init(Cipher.DECRYPT_MODE,new SecretKeySpec(key,"AES"),new IvParameterSpec(iv));return cipher.doFinal(encrypted);}
    private static byte[] sequenceIv(long n){byte[] iv=new byte[16];for(int i=15;i>=8;i--){iv[i]=(byte)n;n>>>=8;}return iv;}
    // 分片/元数据只是可丢弃的缓存：不逐片 fsync（真机上每片一次同步是下载卡死的另一半原因）；最终合成文件在 finalize 时统一 sync。
    private static void writeBytes(File f,byte[] b)throws Exception{try(FileOutputStream out=new FileOutputStream(f)){out.write(b);}}
    private static void writeBytesAtomic(File target,byte[] bytes)throws Exception{File temp=new File(target.getParentFile(),target.getName()+".tmp");writeBytes(temp,bytes);if(target.exists()&&!target.delete())throw new IllegalStateException("无法替换媒体缓存");if(!temp.renameTo(target))throw new IllegalStateException("无法提交媒体缓存");}
    private static String segmentFileName(int index,URL url){String path=url.getPath()==null?"":url.getPath().toLowerCase(java.util.Locale.ROOT);String extension=path.endsWith(".m4s")||path.endsWith(".mp4")?".m4s":path.endsWith(".aac")?".aac":".ts";return String.format(java.util.Locale.ROOT,"segment-%06d%s",index,extension);}
    private static String mapIdentity(Segment s){return String.valueOf(s.mapUrl)+"|"+s.mapOffset+"|"+s.mapLength+"|"+String.valueOf(s.keyUrl)+"|"+(s.explicitIv==null?"":java.util.Arrays.toString(s.explicitIv));}
    private static String segmentIdentity(Segment s){return s.sequence+"|"+s.url.toString()+"|"+s.rangeOffset+"|"+s.rangeLength+"|"+(s.keyUrl==null?"":s.keyUrl.toString())+"|"+(s.explicitIv==null?"sequence-iv":java.util.Arrays.toString(s.explicitIv))+"|"+(s.mapUrl==null?"":s.mapUrl.toString());}
    private static boolean cacheMatches(File file,File metadata,String identity){try{String[] lines=new String(readAll(metadata),StandardCharsets.UTF_8).split("\\n",2);return lines.length==2&&identity.equals(lines[0])&&sha256(readAll(file)).equals(lines[1]);}catch(Exception ignored){return false;}}
    private static byte[] readAll(File file)throws Exception{try(InputStream in=new java.io.FileInputStream(file);ByteArrayOutputStream out=new ByteArrayOutputStream()){byte[] buffer=new byte[8192];int n;while((n=in.read(buffer))!=-1)out.write(buffer,0,n);return out.toByteArray();}}
    private static String sha256(byte[] data)throws Exception{byte[] digest=MessageDigest.getInstance("SHA-256").digest(data);StringBuilder out=new StringBuilder();for(byte b:digest)out.append(String.format(java.util.Locale.ROOT,"%02x",b&255));return out.toString();}
    private static void deleteTree(File f){if(f.isDirectory()){File[] children=f.listFiles();if(children!=null)for(File c:children)deleteTree(c);}f.delete();}
}
