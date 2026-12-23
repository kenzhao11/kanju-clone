package org.dpdns.zhuiju;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.net.Uri;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.Closeable;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;

/** Durable, Phone-only queue metadata. Network transfer is intentionally owned by phase C. */
public final class PhoneDownloadQueue implements Closeable {
    private static final String DB = "phone-downloads.db";
    private static final String TABLE = "phone_downloads";
    private static final Pattern EPISODE = Pattern.compile("[0-9]{1,9}");
    private static final class Helper extends SQLiteOpenHelper {
        Helper(Context context) { super(context, DB, null, 2); }
        @Override public void onCreate(SQLiteDatabase db) {
            db.execSQL("CREATE TABLE " + TABLE + " (id TEXT PRIMARY KEY NOT NULL, show_id TEXT NOT NULL, ep_key TEXT NOT NULL, title TEXT NOT NULL, ep_label TEXT NOT NULL, cover TEXT NOT NULL DEFAULT '', show_total INTEGER NOT NULL DEFAULT 0, url TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL, received INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '', path TEXT NOT NULL DEFAULT '', line_label TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL, UNIQUE(show_id,ep_key))");
        }
        @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
            if (oldVersion < 2) db.execSQL("ALTER TABLE " + TABLE + " ADD COLUMN line_label TEXT NOT NULL DEFAULT ''");
        }
    }
    private final Helper helper;
    private SQLiteDatabase db;
    public PhoneDownloadQueue(Context context) { this(context,true); }
    public PhoneDownloadQueue(Context context,boolean recoverInterrupted) {
        helper = new Helper(context.getApplicationContext()); db = helper.getWritableDatabase();
        if(recoverInterrupted){
            db.beginTransaction();
            try {
                // Only the process-owning service performs crash recovery; an Activity's parallel SQLite handle must not reset live service jobs.
                ContentValues values = new ContentValues(); values.put("status", "queued"); values.put("reason", "应用重启，重新排队"); values.put("updated", System.currentTimeMillis());
                db.update(TABLE, values, "status=?", new String[]{"running"}); db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
        }
    }
    private void ensureOpen() { if (db == null || !db.isOpen()) throw new IllegalStateException("queue closed"); }
    private static String string(JSONObject value, String key) { return value.optString(key, "").trim(); }
    public static boolean isValidUrl(String raw, String kind) {
        try {
            URI uri = new URI(raw);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null || uri.getFragment() != null) return false;
            if (!"hls".equals(kind) && !"mp4".equals(kind)) return false;
            // 对齐 iOS：签名 CDN 的真实媒体链接路径常无扩展名，不再靠扩展名判断；
            // 只保留页面 URL 拒绝（.html/.htm 结尾路径绝不入队）。
            String path = uri.getPath() == null ? "" : uri.getPath().toLowerCase(Locale.ROOT);
            if (path.endsWith(".html") || path.endsWith(".htm")) return false;
            return true;
        } catch (URISyntaxException | RuntimeException e) { return false; }
    }
    private static String safeName(String title, String label, String kind) {
        String base = (title.isEmpty() ? "未命名" : title) + " " + (label.isEmpty() ? "视频" : label);
        base = base.replaceAll("[\\p{Cntrl}<>:\"/\\\\|?*]", "_").replaceAll("\\s+", " ").trim();
        if (base.length() > 120) base = base.substring(0,120);
        return base + ("hls".equals(kind) ? ".mp4" : "." + kind.toLowerCase(Locale.ROOT));
    }
    public synchronized JSONObject enqueue(JSONObject request) {
        ensureOpen(); if (request == null) return null;
        // verified 不再是入队门槛（对齐 iOS build31）；解析器已核 showId/idx/kind/https/无用户名密码。
        String show=string(request,"showId"), ep=string(request,"epKey"), title=string(request,"title"), label=string(request,"epLabel"), url=string(request,"url"), kind=string(request,"kind"), lineLabel=string(request,"lineLabel");
        if (show.isEmpty() || show.length()>256 || !EPISODE.matcher(ep).matches() || !isValidUrl(url,kind)) return null;
        db.beginTransaction();
        try {
            JSONObject existing=findByEpisode(show,ep); if (existing != null) { db.setTransactionSuccessful(); return existing; }
            String id=UUID.randomUUID().toString(); long now=System.currentTimeMillis();
            ContentValues values=new ContentValues(); values.put("id",id); values.put("show_id",show); values.put("ep_key",ep); values.put("title",title); values.put("ep_label",label); values.put("cover",string(request,"cover")); values.put("show_total",request.optInt("showTotal",0)); values.put("url",url); values.put("kind",kind); values.put("name",safeName(title,label,kind)); values.put("status","queued"); values.put("generation",0); values.put("line_label",lineLabel); values.put("updated",now);
            db.insertOrThrow(TABLE,null,values); JSONObject result=findById(id); db.setTransactionSuccessful(); return result;
        } catch (JSONException e) { throw new IllegalStateException(e); } finally { db.endTransaction(); }
    }
    public synchronized JSONObject enqueueResolutionFailure(String show,String ep,String title,String label,String cover,int showTotal,String reason) {
        ensureOpen(); if(show==null||show.trim().isEmpty()||show.length()>256||ep==null||!EPISODE.matcher(ep).matches())return null;
        db.beginTransaction();try{JSONObject old=findByEpisode(show,ep);if(old!=null){db.setTransactionSuccessful();return old;}
            String id=UUID.randomUUID().toString();ContentValues v=new ContentValues();v.put("id",id);v.put("show_id",show);v.put("ep_key",ep);v.put("title",title==null?"":title);v.put("ep_label",label==null?"":label);v.put("cover",cover==null?"":cover);v.put("show_total",showTotal);v.put("url","");v.put("kind","hls");v.put("name",safeName(title==null?"":title,label==null?"":label,"hls"));v.put("status","failed");v.put("reason",reason==null?"片源解析失败":reason.substring(0,Math.min(500,reason.length())));v.put("updated",System.currentTimeMillis());db.insertOrThrow(TABLE,null,v);JSONObject result=findById(id);db.setTransactionSuccessful();return result;
        }catch(JSONException e){throw new IllegalStateException(e);}finally{db.endTransaction();}
    }
    private JSONObject findByEpisode(String show,String ep) throws JSONException { try(Cursor c=db.query(TABLE,null,"show_id=? AND ep_key=?",new String[]{show,ep},null,null,null,"1")){ return c.moveToFirst()?row(c):null; } }
    private JSONObject findById(String id) throws JSONException { try(Cursor c=db.query(TABLE,null,"id=?",new String[]{id},null,null,null,"1")){return c.moveToFirst()?row(c):null;} }
    private static JSONObject row(Cursor c) throws JSONException {
        JSONObject o=new JSONObject(); String[] names={"id","show_id","ep_key","title","ep_label","cover","show_total","url","kind","name","status","received","total","generation","reason","path","line_label"};
        String[] keys={"id","showId","epKey","title","epLabel","cover","showTotal","url","kind","name","status","received","total","generation","reason","path","lineLabel"};
        for(int i=0;i<names.length;i++){int ix=c.getColumnIndexOrThrow(names[i]); if(i==6||i>=11&&i<=13)o.put(keys[i],c.getLong(ix));else o.put(keys[i],c.getString(ix));} return o;
    }
    public synchronized JSONArray snapshot() {
        ensureOpen(); JSONArray result=new JSONArray();
        try(Cursor c=db.query(TABLE,null,null,null,null,null,"updated DESC,id ASC")){while(c.moveToNext())result.put(row(c)); return result;}
        catch(JSONException e){throw new IllegalStateException(e);}
    }
    /** Claim at most two queued records. Phase C must atomically bind each generation to its transfer. */
    public synchronized JSONArray claim() {
        ensureOpen(); JSONArray result=new JSONArray(); db.beginTransaction();
        try(Cursor c=db.query(TABLE,new String[]{"id"},"status='running'",null,null,null,null)) {
            int running=c.getCount(), slots=Math.max(0,2-running); c.close();
            try(Cursor queued=db.query(TABLE,new String[]{"id"},"status='queued'",null,null,null,"updated ASC,id ASC",String.valueOf(slots))) {
                while(slots>0&&queued.moveToNext()) {
                    String id=queued.getString(0); ContentValues v=new ContentValues(); v.put("status","running"); v.put("generation",generation(id)+1); v.put("reason",""); v.put("updated",System.currentTimeMillis());
                    if(db.update(TABLE,v,"id=? AND status='queued'",new String[]{id})==1) try {result.put(findById(id));}catch(JSONException e){throw new IllegalStateException(e);} slots--;
                }
            }
            db.setTransactionSuccessful(); return result;
        } finally {db.endTransaction();}
    }
    private long generation(String id){try(Cursor c=db.query(TABLE,new String[]{"generation"},"id=?",new String[]{id},null,null,null)){return c.moveToFirst()?c.getLong(0):0;}}
    public synchronized boolean progress(String id,long generation,long received,long total) {
        ensureOpen(); if(received<0||total<0)return false; ContentValues v=new ContentValues(); v.put("received",received);v.put("total",total);v.put("updated",System.currentTimeMillis());
        return db.update(TABLE,v,"id=? AND generation=? AND status='running'",new String[]{id,String.valueOf(generation)})==1;
    }
    public synchronized boolean fail(String id,long generation,String reason){return setTerminalIfCurrent(id,generation,"failed",reason);}
    private boolean setTerminalIfCurrent(String id,long generation,String status,String reason){ensureOpen();ContentValues v=new ContentValues();v.put("status",status);v.put("reason",reason==null?"下载失败":reason.substring(0,Math.min(500,reason.length())));v.put("updated",System.currentTimeMillis());return db.update(TABLE,v,"id=? AND generation=? AND status='running'",new String[]{id,String.valueOf(generation)})==1;}
    public synchronized JSONObject control(String id,String action) {
        ensureOpen(); JSONObject item; try{item=findById(id);}catch(JSONException e){throw new IllegalStateException(e);} if(item==null)return null;
        String status=item.optString("status"); String next;
        switch(action){case "pause": if(!"running".equals(status)&&!"queued".equals(status))return item;next="paused";break;
            case "resume":if(!"paused".equals(status))return item;next="queued";break;
            case "cancel":if("done".equals(status)||"cancelled".equals(status))return item;next="cancelled";break;
            default:return null;}
        ContentValues v=new ContentValues();v.put("status",next);v.put("updated",System.currentTimeMillis());if("cancel".equals(action))v.put("reason","已取消");db.update(TABLE,v,"id=? AND status=?",new String[]{id,status});
        try{return findById(id);}catch(JSONException e){throw new IllegalStateException(e);}
    }
    /** Retries replace the source only after a fresh trusted-origin resolution passed this validator. */
    public synchronized JSONObject retry(String id,JSONObject freshSource) {
        ensureOpen(); JSONObject old; try{old=findById(id);}catch(JSONException e){throw new IllegalStateException(e);} if(old==null||!"failed".equals(old.optString("status"))||freshSource==null)return null;
        String show=string(freshSource,"showId"),ep=string(freshSource,"epKey"),url=string(freshSource,"url"),kind=string(freshSource,"kind"); if(!old.optString("showId").equals(show)||!old.optString("epKey").equals(ep)||!isValidUrl(url,kind))return null;
        ContentValues v=new ContentValues();v.put("status","queued");v.put("url",url);v.put("kind",kind);v.put("line_label",string(freshSource,"lineLabel"));v.put("reason","");v.put("received",0);v.put("total",0);v.put("updated",System.currentTimeMillis());db.update(TABLE,v,"id=? AND status='failed'",new String[]{id});try{return findById(id);}catch(JSONException e){throw new IllegalStateException(e);}
    }
    public synchronized JSONObject retryFailedResolution(String id,String show,String ep,String title,String label,String cover,int showTotal,String reason) {
        ensureOpen();
        JSONObject old; try { old = findById(id); } catch (JSONException e) { throw new IllegalStateException(e); }
        if (old == null || !"failed".equals(old.optString("status")) || !old.optString("showId").equals(show) || !old.optString("epKey").equals(ep)) return null;
        ContentValues values = new ContentValues(); values.put("url", ""); values.put("reason", reason); values.put("received", 0); values.put("total", 0); values.put("updated", System.currentTimeMillis());
        db.update(TABLE, values, "id=? AND status='failed'", new String[]{id});
        try { return findById(id); } catch (JSONException e) { throw new IllegalStateException(e); }
    }
    public synchronized void deleteUnfinished(String id){ensureOpen();db.delete(TABLE,"id=? AND status!='done'",new String[]{id});}
    public synchronized boolean delete(String id){ensureOpen();return db.delete(TABLE,"id=?",new String[]{id})==1;}
    public synchronized boolean complete(String id,long generation,String path,long size){ensureOpen();if(path==null||path.isEmpty()||size<0)return false;ContentValues v=new ContentValues();v.put("status","done");v.put("reason","");v.put("received",size);v.put("total",size);v.put("path",path);v.put("updated",System.currentTimeMillis());return db.update(TABLE,v,"id=? AND generation=? AND status='running'",new String[]{id,String.valueOf(generation)})==1;}
    @Override public synchronized void close(){if(db!=null){db.close();db=null;}helper.close();}
}
