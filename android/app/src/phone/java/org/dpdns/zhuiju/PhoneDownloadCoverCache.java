package org.dpdns.zhuiju;

import android.content.Context;
import android.graphics.BitmapFactory;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.security.MessageDigest;

/** Phone-private cover cache; implementation follows the behavior contract tests. */
final class PhoneDownloadCoverCache {
    interface Fetcher { Response fetch(String url) throws Exception; }
    static final class Response { final int status;final String contentType;final byte[] body;Response(int s,String t,byte[] b){status=s;contentType=t;body=b;} }
    // Serialize the short commit/cleanup critical sections, never the network request.
    private static final Object COMMIT_LOCK=new Object();
    private static Fetcher testFetcher;
    static void setFetcherForTests(Fetcher f){testFetcher=f;}
    static String cache(Context context,String showId,String url,boolean referenced){
        if(!referenced||showId==null||showId.isEmpty()||url==null)return null;
        File tmp=null;
        try{
            URI parsed=new URI(url);if(!"https".equalsIgnoreCase(parsed.getScheme())||parsed.getHost()==null||parsed.getUserInfo()!=null||parsed.getFragment()!=null)return null;
            File root=new File(context.getFilesDir(),"DownloadCovers");if(!root.exists()&&!root.mkdirs())return null;
            String key=hex(MessageDigest.getInstance("SHA-256").digest(showId.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
            android.content.SharedPreferences prefs=context.getSharedPreferences("phone-cover-misses",Context.MODE_PRIVATE);
            if(prefs.getBoolean(key,false))return null;
            File existingPng=new File(root,key+".png"),existingJpg=new File(root,key+".jpg");if(existingPng.isFile())return key+".png";if(existingJpg.isFile())return key+".jpg";
            Response response=testFetcher!=null?testFetcher.fetch(url):fetch(url);
            if(response.status==404||response.status==410){prefs.edit().putBoolean(key,true).apply();return null;}
            if(response.status!=200||response.body==null||response.body.length==0||response.body.length>5*1024*1024||response.contentType==null||!response.contentType.toLowerCase(java.util.Locale.ROOT).startsWith("image/"))return null;
            BitmapFactory.Options bounds=new BitmapFactory.Options();bounds.inJustDecodeBounds=true;BitmapFactory.decodeByteArray(response.body,0,response.body.length,bounds);if(bounds.outWidth<=0||bounds.outHeight<=0||bounds.outWidth>8192||bounds.outHeight>8192)return null;
            String ext="image/png".equalsIgnoreCase(response.contentType)?"png":"jpg";File target=new File(root,key+"."+ext);
            tmp=File.createTempFile(key+"-",".tmp",root);
            try(FileOutputStream out=new FileOutputStream(tmp)){out.write(response.body);out.getFD().sync();}
            synchronized(COMMIT_LOCK){
                // The caller's boolean describes an old UI snapshot; SQLite is authoritative.
                if(!isReferenced(context,showId)||!tmp.renameTo(target))return null;
                return target.getName();
            }
        }catch(Exception ignored){return null;}
        finally{if(tmp!=null&&tmp.exists())tmp.delete();}
    }
    private static Response fetch(String url)throws Exception{HttpURLConnection c=(HttpURLConnection)new java.net.URL(url).openConnection();c.setInstanceFollowRedirects(false);c.setConnectTimeout(6000);c.setReadTimeout(8000);try{int status=c.getResponseCode();if(status!=200)return new Response(status,c.getContentType(),null);try(InputStream in=c.getInputStream();java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream()){byte[] b=new byte[8192];int n;while((n=in.read(b))!=-1){out.write(b,0,n);if(out.size()>5*1024*1024)return new Response(200,c.getContentType(),null);}return new Response(200,c.getContentType(),out.toByteArray());}}finally{c.disconnect();}}
    static File file(Context context,String relative){if(relative==null||relative.isEmpty()||relative.contains("/")||relative.contains("\\")||relative.equals(".")||relative.equals(".."))return null;try{File root=new File(context.getFilesDir(),"DownloadCovers");File target=new File(root,relative);if((android.system.Os.lstat(target.getAbsolutePath()).st_mode&android.system.OsConstants.S_IFMT)==android.system.OsConstants.S_IFLNK)return null;return target.isFile()?target:null;}catch(Exception e){return null;}}
    private static boolean isReferenced(Context context,String showId){
        PhoneDownloadQueue current=new PhoneDownloadQueue(context,false);
        try{org.json.JSONArray rows=current.snapshot();for(int i=0;i<rows.length();i++){org.json.JSONObject row=rows.optJSONObject(i);if(row!=null&&showId.equals(row.optString("showId")))return true;}return false;}
        finally{current.close();}
    }
    static void cleanupIfUnused(Context context,String showId,org.json.JSONArray rows){synchronized(COMMIT_LOCK){try{for(int i=0;i<rows.length();i++){org.json.JSONObject row=rows.optJSONObject(i);if(row!=null&&showId.equals(row.optString("showId")))return;}String key=hex(MessageDigest.getInstance("SHA-256").digest(showId.getBytes(java.nio.charset.StandardCharsets.UTF_8)));File root=new File(context.getFilesDir(),"DownloadCovers");for(String suffix:new String[]{".png",".jpg",".tmp"})new File(root,key+suffix).delete();context.getSharedPreferences("phone-cover-misses",Context.MODE_PRIVATE).edit().remove(key).apply();}catch(Exception ignored){}}}
    private static String hex(byte[] bytes){StringBuilder s=new StringBuilder();for(byte b:bytes)s.append(String.format(java.util.Locale.ROOT,"%02x",b&255));return s.toString();}
}
