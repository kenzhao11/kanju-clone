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
    private final Context context;
    private final PhoneDownloadQueue queue;
    private final Listener listener;
    private final ExecutorService executor=Executors.newFixedThreadPool(2);
    private final Handler main=new Handler(Looper.getMainLooper());
    private final ConcurrentHashMap<String,HttpURLConnection> active=new ConcurrentHashMap<>();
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
                    // HLS received is bytes; until every resource length is known, do not fabricate a byte total.
                    queue.progress(id,generation,received,0);
                    try { JSONObject update=new JSONObject(task.toString());update.put("received",received);update.put("total",0);emit("progress",update); } catch(Exception ignored) { }
                });
                if(!queue.complete(id,generation,manifest.getAbsolutePath(),transferred.get())) throw new IllegalStateException("HLS 队列状态已变化，拒绝提交完成状态");
                JSONObject done=new JSONObject(task.toString());done.put("path",manifest.getAbsolutePath());done.put("name",manifest.getName());done.put("size",transferred.get());done.put("status","done");emit("done",done);
            } catch(InterruptedException stoppedTransfer) { }
            catch(Exception failure) { boolean marked=queue.fail(id,generation,failure.getMessage());if(marked){try{JSONObject failed=new JSONObject(task.toString());failed.put("reason",failure.getMessage()==null?"HLS 下载失败":failure.getMessage());failed.put("status","failed");emit("failed",failed);}catch(Exception ignored){emit("failed",task);}} }
            finally { kick(); }
            return;
        }
        HttpURLConnection connection=null;File part=null;
        try{
            connection=(HttpURLConnection)new URL(url).openConnection();active.put(id,connection);
            connection.setConnectTimeout(15000);connection.setReadTimeout(30000);connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Accept","*/*");connection.setRequestProperty("Referer","https://zhuiju.dpdns.org/");
            int status=connection.getResponseCode();if(status<200||status>=300)throw new IllegalStateException("片源服务器返回 "+status);
            long total=connection.getContentLength();File dir=new File(context.getFilesDir(),"Downloads");if(!dir.exists()&&!dir.mkdirs())throw new IllegalStateException("无法创建下载目录");
            String name=task.optString("name","episode.mp4").replaceAll("[^\\p{L}\\p{N} ._()\\-]","_");part=new File(dir,id+".part");
            long received=0;try(InputStream input=connection.getInputStream();FileOutputStream output=new FileOutputStream(part,false)){
                byte[] buffer=new byte[64*1024];int count;
                while((count=input.read(buffer))!=-1){if(stopped||active.get(id)!=connection||!isRunning(id,generation))throw new InterruptedException("下载已暂停或取消");output.write(buffer,0,count);received+=count;queue.progress(id,generation,received,total);JSONObject progress=new JSONObject(task.toString());progress.put("received",received);progress.put("total",total);emit("progress",progress);}
                output.getFD().sync();
            }
            if(stopped||!isRunning(id,generation))throw new InterruptedException("下载已暂停或取消");
            if(total>0&&received!=total)throw new IllegalStateException("下载不完整（"+received+"/"+total+"）");
            File completed=new File(dir,name);if(completed.exists())completed=new File(dir,id+"-"+name);
            if(!part.renameTo(completed))throw new IllegalStateException("无法保存下载文件");
            if(!queue.complete(id,generation,completed.getAbsolutePath(),received)){completed.delete();return;}
            JSONObject done=new JSONObject(task.toString());done.put("path",completed.getAbsolutePath());done.put("size",received);done.put("name",completed.getName());done.put("received",received);done.put("total",total);done.put("status","done");emit("done",done);
        }catch(InterruptedException ignored){if(part!=null)part.delete();}
        catch(Exception failure){if(part!=null)part.delete();boolean markedFailed=queue.fail(id,generation,failure.getMessage());if(markedFailed){try{JSONObject failed=new JSONObject(task.toString());failed.put("reason",failure.getMessage()==null?"下载失败":failure.getMessage());failed.put("status","failed");emit("failed",failed);}catch(Exception ignored){emit("failed",task);}}else emit("snapshot",task);}
        finally{active.remove(id);if(connection!=null)connection.disconnect();kick();}
    }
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
            if (!isPrivateRegularFile(rootPath, target)) return false;
            if (target.exists() && !target.delete()) return false;
            File partial = new File(root, id + ".part");
            if (partial.exists()) {
                if (!isPrivateRegularFile(rootPath, partial) || !partial.delete()) return false;
            }
            return true;
        } catch (Exception error) { return false; }
    }
    private static boolean isPrivateRegularFile(String rootPath, File file) throws Exception {
        String resolvedPath = file.getCanonicalPath();
        if (!resolvedPath.startsWith(rootPath) || file.isDirectory()) return false;
        if (file.exists() && (Os.lstat(file.getAbsolutePath()).st_mode & OsConstants.S_IFMT) == OsConstants.S_IFLNK) return false;
        return true;
    }
    public boolean delete(String id,String ignoredPagePath){
        JSONObject task=null;JSONArray tasks=queue.snapshot();for(int i=0;i<tasks.length();i++){JSONObject item=tasks.optJSONObject(i);if(item!=null&&id.equals(item.optString("id"))){task=item;break;}}
        if(task==null)return false;
        String trustedPath=task.optString("path","");
        HttpURLConnection connection=active.remove(id);if(connection!=null)connection.disconnect();
        if(!deletePrivateFile(context,id,trustedPath))return false;
        return queue.delete(id);
    }
    public void control(String id,String command){queue.control(id,command);if("pause".equals(command)||"cancel".equals(command)){HttpURLConnection connection=active.get(id);if(connection!=null)connection.disconnect();}emit("snapshot",new JSONObject());kick();}

    public void close(){stopped=true;for(HttpURLConnection connection:active.values())connection.disconnect();executor.shutdownNow();}
    public void awaitTermination() throws InterruptedException { executor.awaitTermination(Long.MAX_VALUE, java.util.concurrent.TimeUnit.NANOSECONDS); }
}
