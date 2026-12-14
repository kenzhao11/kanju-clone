package org.dpdns.zhuiju;

import android.net.Uri;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.File;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Deterministic two-level projection of Phone's persistent download queue. */
final class PhoneDownloadLibrary {
    private PhoneDownloadLibrary() {}
    static JSONArray group(JSONArray rows)throws JSONException{
        Map<String,List<JSONObject>> buckets=new LinkedHashMap<>();
        for(int i=0;i<rows.length();i++){JSONObject row=rows.optJSONObject(i);if(row!=null){String key=row.optString("showId");List<JSONObject> bucket=buckets.get(key);if(bucket==null){bucket=new ArrayList<>();buckets.put(key,bucket);}bucket.add(row);}}
        List<List<JSONObject>> shows=new ArrayList<>(buckets.values());java.util.Collections.sort(shows,(a,b)->{boolean aa=active(a),bb=active(b);if(aa!=bb)return aa?-1:1;return a.get(0).optString("title").compareToIgnoreCase(b.get(0).optString("title"));});
        JSONArray result=new JSONArray();for(List<JSONObject> list:shows){java.util.Collections.sort(list,(a,b)->{int state=rank(a.optString("status"))-rank(b.optString("status"));return state!=0?state:number(a.optString("epKey"))-number(b.optString("epKey"));});JSONObject first=list.get(0),show=new JSONObject();JSONArray episodes=new JSONArray();long bytes=0;int done=0;for(JSONObject row:list){episodes.put(row);if("done".equals(row.optString("status"))){done++;File file=new File(row.optString("path"));if(file.isFile())bytes+=file.length();}}show.put("showId",first.optString("showId")).put("title",first.optString("title")).put("cover",first.optString("cover")).put("doneCount",done).put("bytes",bytes).put("episodes",episodes);result.put(show);}return result;
    }
    private static boolean active(List<JSONObject> rows){for(JSONObject r:rows)if("running".equals(r.optString("status"))||"queued".equals(r.optString("status")))return true;return false;}
    private static int rank(String s){switch(s){case "running":return 0;case "queued":return 1;case "paused":return 2;case "done":return 3;case "failed":return 4;default:return 5;}}
    private static int number(String s){try{return Integer.parseInt(s);}catch(NumberFormatException e){return Integer.MAX_VALUE;}}
    private static boolean symlink(File file){try{return (android.system.Os.lstat(file.getAbsolutePath()).st_mode&android.system.OsConstants.S_IFMT)==android.system.OsConstants.S_IFLNK;}catch(android.system.ErrnoException e){return false;}}
    static long actualBytes(File f){if(f==null||symlink(f))return 0;if(f.isFile())return f.length();File[] children=f.listFiles();if(children==null)return 0;long sum=0;for(File c:children)sum+=actualBytes(c);return sum;}
    static long availableBytes(File filesDir){return new android.os.StatFs(filesDir.getAbsolutePath()).getAvailableBytes();}
    static boolean isShareableCompletedFile(File downloads,String status,String path){if(!"done".equals(status)||path==null||path.isEmpty())return false;try{File f=new File(path);if(symlink(f)||!f.isFile())return false;String root=downloads.getCanonicalPath(),target=f.getCanonicalPath();if(!target.startsWith(root+File.separator))return false;String n=f.getName();int dot=n.lastIndexOf('.');if(dot<0)return false;return java.util.Arrays.asList("mp4","m4v","mov","mkv","ts").contains(n.substring(dot+1).toLowerCase(java.util.Locale.ROOT));}catch(Exception e){return false;}}
}
