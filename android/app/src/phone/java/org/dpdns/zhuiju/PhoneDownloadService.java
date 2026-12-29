package org.dpdns.zhuiju;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;

/** Owns Phone download execution independently of the WebView Activity lifecycle. */
public final class PhoneDownloadService extends Service {
    public static final String ACTION_START="org.dpdns.zhuiju.action.START_DOWNLOADS";
    public static final String ACTION_CONTROL="org.dpdns.zhuiju.action.CONTROL_DOWNLOAD";
    public static final String ACTION_DELETE="org.dpdns.zhuiju.action.DELETE_DOWNLOAD";
    private static final String CHANNEL="phone-downloads";
    private static final int NOTIFICATION_ID=3019;
    private PhoneDownloadQueue queue;
    private PhoneDownloadWorker worker;
    @Override public void onCreate(){super.onCreate();ensureChannel();startForeground(NOTIFICATION_ID,buildNotification());queue=new PhoneDownloadQueue(this);worker=new PhoneDownloadWorker(this,queue,(event,task)->{android.os.Handler handler=new android.os.Handler(android.os.Looper.getMainLooper());handler.post(()->{Intent update=new Intent("org.dpdns.zhuiju.DOWNLOAD_EVENT");update.setPackage(getPackageName());update.putExtra("event",event);update.putExtra("task",task.toString());sendBroadcast(update);if(("done".equals(event)||"failed".equals(event))&&!hasPending()){if(Build.VERSION.SDK_INT>=24)stopForeground(STOP_FOREGROUND_REMOVE);else stopForeground(true);stopSelf();}});});}
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(worker==null||queue==null){onCreate();}
        if(worker!=null&&intent!=null&&ACTION_CONTROL.equals(intent.getAction())) worker.control(intent.getStringExtra("id"),intent.getStringExtra("command"));
        if(worker!=null&&intent!=null&&ACTION_DELETE.equals(intent.getAction())) {
            String id=intent.getStringExtra("id"),path=intent.getStringExtra("path");
            String showId=intent.getStringExtra("showId"),epKey=intent.getStringExtra("epKey");
            org.json.JSONObject before=null,beforeId=null;org.json.JSONArray prior=queue.snapshot();for(int n=0;n<prior.length();n++){org.json.JSONObject row=prior.optJSONObject(n);if(row==null)continue;boolean sameEpisode=showId!=null&&showId.equals(row.optString("showId"))&&epKey!=null&&epKey.equals(row.optString("epKey"));if(sameEpisode){before=row;break;}if(id!=null&&id.equals(row.optString("id")))beforeId=row;}if(before==null)before=beforeId;
            boolean deleted=worker.delete(id,path,showId,epKey);
            if(deleted&&before!=null)PhoneDownloadCoverCache.cleanupIfUnused(this,before.optString("showId"),queue.snapshot());
            org.json.JSONObject payload=new org.json.JSONObject();try{payload.put("event","deleteResult");payload.put("ok",deleted);payload.put("id",before==null?"":before.optString("id"));payload.put("showId",intent.getStringExtra("showId"));payload.put("epKey",intent.getStringExtra("epKey"));payload.put("path",path);String deleteGen=intent.getStringExtra("deleteGen");if(deleteGen==null||deleteGen.isEmpty())deleteGen="native-"+java.util.UUID.randomUUID().toString();payload.put("deleteGen",deleteGen);payload.put("reason",deleted?"":"删除文件失败");}catch(org.json.JSONException ignored){}
            Intent result=new Intent("org.dpdns.zhuiju.DOWNLOAD_EVENT").setPackage(getPackageName()).putExtra("event","deleteResult").putExtra("task",payload.toString());sendBroadcast(result);
            if(!deleted)android.util.Log.w("PhoneDownloadService","private download deletion failed");
        }
        if(worker!=null)worker.kick();
        if(!hasPending() && intent != null) { if(Build.VERSION.SDK_INT>=24)stopForeground(STOP_FOREGROUND_REMOVE);else stopForeground(true);stopSelfResult(startId); }
        return START_STICKY;
    }
    private boolean hasPending(){if(queue==null)return false;org.json.JSONArray rows=queue.snapshot();for(int i=0;i<rows.length();i++){String state=rows.optJSONObject(i).optString("status");if("queued".equals(state)||"running".equals(state))return true;}return false;}
    @Override public IBinder onBind(Intent intent){return null;}
    @Override public void onDestroy(){if(worker!=null)worker.close();if(queue!=null){PhoneDownloadQueue closing=queue;PhoneDownloadWorker closingWorker=worker;new Thread(()->{try{if(closingWorker!=null)closingWorker.awaitTermination();}catch(InterruptedException e){Thread.currentThread().interrupt();}closing.close();},"phone-download-service-close").start();}super.onDestroy();}
    private void ensureChannel(){if(Build.VERSION.SDK_INT>=26){NotificationChannel channel=new NotificationChannel(CHANNEL,"下载任务",NotificationManager.IMPORTANCE_LOW);channel.setDescription("显示正在执行的下载任务");((NotificationManager)getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(channel);}}
    private Notification buildNotification(){Intent open=new Intent(this,PhoneDownloadLibraryActivity.class);PendingIntent content=PendingIntent.getActivity(this,0,open,Build.VERSION.SDK_INT>=23?PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT:PendingIntent.FLAG_UPDATE_CURRENT);return new NotificationCompat.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle("阿噗影视下载").setContentText("下载任务正在后台运行").setContentIntent(content).setOngoing(true).setOnlyAlertOnce(true).build();}
}
