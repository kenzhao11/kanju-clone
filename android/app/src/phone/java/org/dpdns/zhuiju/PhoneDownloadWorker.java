package org.dpdns.zhuiju;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.system.Os;
import android.system.OsConstants;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Basic resumable-by-retry direct-media transfer worker. HLS parsing is phase C. */
public final class PhoneDownloadWorker {
    public interface Listener { void changed(String event, JSONObject task); }
    interface ConnectionFactory { HttpURLConnection open(URL url) throws Exception; }
    private static volatile ConnectionFactory testConnectionFactory;
    static void setTestConnectionFactory(ConnectionFactory factory){testConnectionFactory=factory;}
    private static HttpURLConnection openConnection(URL url)throws Exception{ConnectionFactory factory=testConnectionFactory;return factory==null?(HttpURLConnection)url.openConnection():factory.open(url);}
    static final class RangeResponse { final int status; final String contentRange; final byte[] body; RangeResponse(int status,String contentRange,byte[] body){this.status=status;this.contentRange=contentRange;this.body=body;} }
    static byte[] appendValidatedRange(byte[] prefix,long offset,long total,RangeResponse response){
        if(response==null||response.status!=206)throw new IllegalStateException("Range 响应必须是 206");
        java.util.regex.Matcher m=java.util.regex.Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+|\\*)").matcher(response.contentRange==null?"":response.contentRange);
        if(!m.matches()||Long.parseLong(m.group(1))!=offset||(!"*".equals(m.group(3))&&Long.parseLong(m.group(3))!=total))throw new IllegalStateException("Content-Range 不匹配");
        byte[] out=java.util.Arrays.copyOf(prefix,prefix.length+response.body.length);System.arraycopy(response.body,0,out,prefix.length,response.body.length);return out;
    }
    private final Context context;
    private final PhoneDownloadQueue queue;
    private final Listener listener;
    private final ExecutorService executor=Executors.newFixedThreadPool(2);
    private final Handler main=new Handler(Looper.getMainLooper());
    private final ConcurrentHashMap<String,HttpURLConnection> active=new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String,java.util.Set<HttpURLConnection>> activeHls=new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String,Integer> retryCount=new ConcurrentHashMap<>();
    private volatile boolean stopped;
    public PhoneDownloadWorker(Context context,PhoneDownloadQueue queue,Listener listener){this.context=context.getApplicationContext();this.queue=queue;this.listener=listener;}
    public synchronized void kick(){ if(stopped)return;JSONArray claimed=queue.claim();for(int i=0;i<claimed.length();i++){JSONObject task=claimed.optJSONObject(i);if(task!=null){emit("snapshot",task);executor.execute(()->download(task));}} }
    private void emit(String event,JSONObject task){if(listener!=null)main.post(()->listener.changed(event,task));}
    private void download(JSONObject task){
        String id=task.optString("id"),url=task.optString("url"),kind=task.optString("kind");long generation=task.optLong("generation");
        if(!PhoneDownloadQueue.isValidUrl(url,kind)){queue.fail(id,generation,"拒绝非法下载地址");emit("failed",task);kick();return;}
        if("hls".equals(kind)){
            try {
                java.util.concurrent.atomic.AtomicLong transferred=new java.util.concurrent.atomic.AtomicLong();
                File manifest=HlsDownloadEngine.download(context,queue,task,()->!stopped&&isRunning(id,generation),(received,total)->{
                    transferred.set(received);
                    queue.progress(id,generation,received,0);
                    try { JSONObject update=new JSONObject(task.toString());update.put("received",received);update.put("total",0);emit("progress",update); } catch(Exception ignored) { }
                },new HlsDownloadEngine.ConnectionObserver(){
                    @Override public void opened(HttpURLConnection connection){synchronized(activeHls){java.util.Set<HttpURLConnection> connections=activeHls.get(id);if(connections==null){connections=new java.util.HashSet<>();activeHls.put(id,connections);}connections.add(connection);}}
                    @Override public void closed(HttpURLConnection connection){synchronized(activeHls){java.util.Set<HttpURLConnection> connections=activeHls.get(id);if(connections!=null){connections.remove(connection);if(connections.isEmpty())activeHls.remove(id);}}}
                });
                if(!queue.complete(id,generation,manifest.getAbsolutePath(),transferred.get())) throw new IllegalStateException("HLS 队列状态已变化，拒绝提交完成状态");
                retryCount.remove(id);JSONObject done=new JSONObject(task.toString());done.put("path",manifest.getAbsolutePath());done.put("name",manifest.getName());done.put("size",transferred.get());done.put("status","done");emit("done",done);
            } catch(InterruptedException stoppedTransfer) { }
            catch(Exception failure) {disconnectActive(id);boolean marked=queue.fail(id,generation,failure.getMessage());if(marked){try{JSONObject failed=new JSONObject(task.toString());failed.put("reason",failure.getMessage()==null?"HLS 下载失败":failure.getMessage());failed.put("status","failed");emit("failed",failed);}catch(Exception ignored){emit("failed",task);}} }
            finally { kick(); }
            return;
        }
        HttpURLConnection connection=null;File part=null;boolean retryScheduled=false;
        try{
            File dir=new File(context.getFilesDir(),"Downloads");if(!dir.exists()&&!dir.mkdirs())throw new IllegalStateException("无法创建下载目录");
            String name=task.optString("name","episode.mp4").replaceAll("[^\\p{L}\\p{N} ._()\\-]","_");part=new File(dir,id+".part");
            File partMetadata=new File(dir,id+".part.meta");long resumeAt=part.isFile()&&matchesPartialMetadata(partMetadata,url,part.length())?part.length():0;
            String[] validators=resumeAt>0?partialValidators(partMetadata):new String[]{"",""};String expectedEtag=validators[0],expectedLastModified=validators[1];if(resumeAt>0&&expectedEtag.isEmpty()&&expectedLastModified.isEmpty())resumeAt=0;
            if(resumeAt==0&&part.isFile()&&!part.delete())throw new IllegalStateException("无法清理来源不匹配的下载分片");
            connection=openConnection(new URL(url));active.put(id,connection);
            connection.setConnectTimeout(15000);connection.setReadTimeout(30000);connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Accept","*/*");connection.setRequestProperty("Referer","https://zhuiju.dpdns.org/");
            if(resumeAt>0){connection.setRequestProperty("Range","bytes="+resumeAt+"-");if(!expectedEtag.isEmpty())connection.setRequestProperty("If-Range",expectedEtag);else if(!expectedLastModified.isEmpty())connection.setRequestProperty("If-Range",expectedLastModified);}
            int status=connection.getResponseCode();
            if(status==416&&resumeAt>0){connection.disconnect();active.remove(id);resumeAt=0;connection=openConnection(new URL(url));active.put(id,connection);connection.setConnectTimeout(15000);connection.setReadTimeout(30000);connection.setInstanceFollowRedirects(false);connection.setRequestProperty("Accept","*/*");connection.setRequestProperty("Referer","https://zhuiju.dpdns.org/");status=connection.getResponseCode();}
            if(status<200||status>=300)throw new IllegalStateException("片源服务器返回 "+status);
            long contentLength=connection.getContentLength();long total=Math.max(0,contentLength);
            if(resumeAt>0&&status==206){String responseEtag=connection.getHeaderField("ETag"),responseLastModified=connection.getHeaderField("Last-Modified");if(!expectedEtag.isEmpty()&&!expectedEtag.equals(responseEtag)||!expectedLastModified.isEmpty()&&!expectedLastModified.equals(responseLastModified))throw new IllegalStateException("Range 来源校验器已变化");String contentRange=connection.getHeaderField("Content-Range");java.util.regex.Matcher range=java.util.regex.Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)").matcher(contentRange==null?"":contentRange);if(!range.matches()||Long.parseLong(range.group(1))!=resumeAt)throw new IllegalStateException("Content-Range 不匹配");long end=Long.parseLong(range.group(2));total=Long.parseLong(range.group(3));if(end<resumeAt||end>=total||(contentLength>=0&&contentLength!=end-resumeAt+1))throw new IllegalStateException("Content-Range 长度不匹配");}
            else if(resumeAt>0&&status==200){resumeAt=0;}
            else if(status==206&&resumeAt==0)throw new IllegalStateException("服务器返回意外的部分内容");
            if(contentLength>=0&&status==206){String cr=connection.getHeaderField("Content-Range");java.util.regex.Matcher m=java.util.regex.Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)").matcher(cr==null?"":cr);if(m.matches())contentLength=Long.parseLong(m.group(2))-Long.parseLong(m.group(1))+1;}
            String responseEtag=connection.getHeaderField("ETag"),responseLastModified=connection.getHeaderField("Last-Modified");
            writePartialMetadata(partMetadata,url,total,responseEtag,responseLastModified);
            long received=resumeAt;try(InputStream input=connection.getInputStream();FileOutputStream output=new FileOutputStream(part,resumeAt>0&&status==206)){
                byte[] buffer=new byte[64*1024];int count;
                while((count=input.read(buffer))!=-1){if(stopped||active.get(id)!=connection||!isRunning(id,generation))throw new InterruptedException("下载已暂停或取消");output.write(buffer,0,count);received+=count;writePartialMetadata(partMetadata,url,total,responseEtag,responseLastModified);queue.progress(id,generation,received,total);JSONObject progress=new JSONObject(task.toString());progress.put("received",received);progress.put("total",total);emit("progress",progress);}
                output.getFD().sync();
            }
            if(stopped||!isRunning(id,generation))throw new InterruptedException("下载已暂停或取消");
            if(total>0&&received!=total)throw new IllegalStateException("下载不完整（"+received+"/"+total+"）");
            File completed=new File(dir,name);if(completed.exists())completed=new File(dir,id+"-"+name);
            if(!part.renameTo(completed))throw new IllegalStateException("无法保存下载文件");
            if(!queue.complete(id,generation,completed.getAbsolutePath(),received)){completed.delete();return;}partMetadata.delete();
            JSONObject done=new JSONObject(task.toString());done.put("path",completed.getAbsolutePath());done.put("size",received);done.put("name",completed.getName());done.put("received",received);done.put("total",total);done.put("status","done");emit("done",done);
        }catch(InterruptedException ignored){ /* Keep the private .part file for a future validated Range retry. */ }
        catch(Exception failure){
            Integer previousRetryCount=retryCount.get(id);int prior=previousRetryCount==null?0:previousRetryCount;
            if(isRunning(id,generation)&&prior<3){retryCount.put(id,prior+1);retryScheduled=true;emit("retry",task);}
            else {retryCount.remove(id);boolean markedFailed=queue.fail(id,generation,failure.getMessage());if(markedFailed){try{JSONObject failed=new JSONObject(task.toString());failed.put("reason",failure.getMessage()==null?"下载失败":failure.getMessage());failed.put("status","failed");emit("failed",failed);}catch(Exception ignored){emit("failed",task);}}else emit("snapshot",task);}
        }
        finally{if(connection!=null)active.remove(id,connection);if(connection!=null)connection.disconnect();if(retryScheduled){Integer retryAttempt=retryCount.get(id);final int attempt=retryAttempt==null?1:retryAttempt;try{executor.execute(()->{try{Thread.sleep(Math.min(4000L,250L<<Math.min(4,attempt)));}catch(InterruptedException interrupted){Thread.currentThread().interrupt();return;}if(isRunning(id,generation)&&!stopped)download(task);});}catch(java.util.concurrent.RejectedExecutionException ignored){}}else{if(!"running".equals(findStatus(id)))retryCount.remove(id);kick();}}
    }
    private static void writePartialMetadata(File metadata,String url,long total,String etag,String lastModified)throws Exception{JSONObject value=new JSONObject().put("url",url).put("total",total).put("etag",etag==null?"":etag).put("lastModified",lastModified==null?"":lastModified);try(FileOutputStream out=new FileOutputStream(metadata)){out.write(value.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));out.getFD().sync();}}
    private static boolean matchesPartialMetadata(File metadata,String url,long currentLength){try{JSONObject value=readPartialMetadata(metadata);return value!=null&&url.equals(value.optString("url"))&&value.optLong("total")>=currentLength&&currentLength>0;}catch(Exception ignored){return false;}}
    private static String[] partialValidators(File metadata){try{JSONObject value=readPartialMetadata(metadata);return value==null?new String[]{"",""}:new String[]{value.optString("etag"),value.optString("lastModified")};}catch(Exception ignored){return new String[]{"",""};}}
    private static JSONObject readPartialMetadata(File metadata)throws Exception{byte[] bytes=new byte[(int)Math.min(metadata.length(),8192)];try(java.io.FileInputStream in=new java.io.FileInputStream(metadata)){int read=in.read(bytes);if(read<=0)return null;return new JSONObject(new String(bytes,0,read,java.nio.charset.StandardCharsets.UTF_8));}}
    private String findStatus(String id){JSONArray tasks=queue.snapshot();for(int i=0;i<tasks.length();i++){JSONObject item=tasks.optJSONObject(i);if(item!=null&&id.equals(item.optString("id")))return item.optString("status");}return "";}
    private boolean isRunning(String id,long generation){JSONArray tasks=queue.snapshot();for(int i=0;i<tasks.length();i++){JSONObject item=tasks.optJSONObject(i);if(item!=null&&id.equals(item.optString("id")))return "running".equals(item.optString("status"))&&generation==item.optLong("generation");}return false;}
    public static boolean deletePrivateFile(Context context,String id,String path){
        try {
            File root = new File(context.getFilesDir(), "Downloads");
            if (!root.exists() && !root.mkdirs()) return false;
            String rootPath = root.getCanonicalPath() + File.separator;
            File target;
            if (path == null || path.isEmpty()) target = new File(root, id + ".part");
            else if (path.startsWith("Downloads/")) target = new File(root, path.substring("Downloads/".length()));
            else target = new File(path);
            if (!deletePrivateTree(rootPath,target)) return false;
            File partial = new File(root, id + ".part");
            if (partial.exists() && !deletePrivateTree(rootPath,partial)) return false;
            File hlsPartial = new File(root,".hls-"+id+".partial");
            if (hlsPartial.exists() && !deletePrivateTree(rootPath,hlsPartial)) return false;
            return true;
        } catch (Exception error) { return false; }
    }
    private static boolean isPrivateRegularFile(String rootPath, File file) throws Exception {
        String resolvedPath = file.getCanonicalPath();
        if (!resolvedPath.startsWith(rootPath) || file.isDirectory()) return false;
        if (file.exists() && (Os.lstat(file.getAbsolutePath()).st_mode & OsConstants.S_IFMT) == OsConstants.S_IFLNK) return false;
        return true;
    }
    private static boolean deletePrivateTree(String rootPath,File target)throws Exception{
        String absolute=target.getAbsolutePath();if(!absolute.startsWith(rootPath))return false;
        if(target.exists()&&(Os.lstat(absolute).st_mode&OsConstants.S_IFMT)==OsConstants.S_IFLNK)return false;
        if(target.isDirectory()){File[] children=target.listFiles();if(children==null)return false;for(File child:children)if(!deletePrivateTree(rootPath,child))return false;}
        return !target.exists()||target.delete();
    }
    static boolean deleteStoredDownload(Context context,String id,String storedPath){
        try{
            File root=new File(context.getFilesDir(),"Downloads");if(!root.exists()&&!root.mkdirs())return false;String rootPath=root.getCanonicalPath()+File.separator;File target;
            if(storedPath==null||storedPath.isEmpty())target=new File(root,id+".part");else target=new File(storedPath);
            if("index.m3u8".equalsIgnoreCase(target.getName()))target=target.getParentFile();
            if(!deletePrivateTree(rootPath,target))return false;
            File partial=new File(root,id+".part");if(partial.exists()&&!deletePrivateTree(rootPath,partial))return false;
            File partialMetadata=new File(root,id+".part.meta");if(partialMetadata.exists()&&!deletePrivateTree(rootPath,partialMetadata))return false;
            File hlsPartial=new File(root,".hls-"+id+".partial");if(hlsPartial.exists()&&!deletePrivateTree(rootPath,hlsPartial))return false;
            return true;
        }catch(Exception e){return false;}
    }
    public boolean delete(String id,String ignoredPagePath){
        JSONObject task=null;JSONArray tasks=queue.snapshot();for(int i=0;i<tasks.length();i++){JSONObject item=tasks.optJSONObject(i);if(item!=null&&id.equals(item.optString("id"))){task=item;break;}}
        if(task==null)return false;
        String trustedPath=task.optString("path","");
        disconnectActive(id);
        if(!deletePrivateFile(context,id,trustedPath))return false;
        return queue.delete(id);
    }
    private void disconnectActive(String id){HttpURLConnection connection=active.get(id);if(connection!=null)connection.disconnect();synchronized(activeHls){java.util.Set<HttpURLConnection> hls=activeHls.get(id);if(hls!=null)for(HttpURLConnection item:hls)item.disconnect();}}
    public void control(String id,String command){queue.control(id,command);if("pause".equals(command)||"cancel".equals(command)){retryCount.remove(id);disconnectActive(id);}emit("snapshot",new JSONObject());kick();}

    public void close(){stopped=true;for(HttpURLConnection connection:active.values())connection.disconnect();synchronized(activeHls){for(java.util.Set<HttpURLConnection> connections:activeHls.values())for(HttpURLConnection connection:connections)connection.disconnect();}executor.shutdownNow();}
    public void awaitTermination() throws InterruptedException { executor.awaitTermination(Long.MAX_VALUE, java.util.concurrent.TimeUnit.NANOSECONDS); }
}
