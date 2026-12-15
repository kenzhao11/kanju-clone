package org.dpdns.zhuiju;

import android.content.Context;
import android.net.Uri;
import android.util.Log;
import androidx.media3.exoplayer.hls.playlist.HlsMediaPlaylist;
import androidx.media3.exoplayer.hls.playlist.HlsPlaylist;
import androidx.media3.exoplayer.hls.playlist.HlsPlaylistParser;
import java.io.*;
import java.util.*;
import org.json.*;

/** A playback list is derived from persisted completed records, never an Intent path or web URL. */
@androidx.annotation.OptIn(markerClass=androidx.media3.common.util.UnstableApi.class)
final class PhoneOfflinePlaylist {
    private PhoneOfflinePlaylist() {}

    private static final String TAG = "ZhuijuOffline";
    private static final java.util.Map<String,String> REJECTIONS = new java.util.HashMap<>();
    static String rejectionReason(String id){ synchronized(REJECTIONS){ return REJECTIONS.get(id); } }

    static JSONArray load(Context context, JSONArray rows, String showId) throws JSONException {
        List<JSONObject> playable = new ArrayList<>();
        synchronized(REJECTIONS){ REJECTIONS.clear(); }
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null || !showId.equals(row.optString("showId")) || !"done".equals(row.optString("status"))) continue;
            try {
                allowedFiles(context, row);
                playable.add(new JSONObject(row.toString()));
            } catch (Exception e) {
                // Log.w ships in Release too: a phone logcat must be able to show which check dropped the row.
                String reason = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                Log.w(TAG, "reject id=" + row.optString("id") + " kind=" + row.optString("kind") + " path=" + row.optString("path") + " reason=" + e.getClass().getSimpleName() + ": " + reason);
                synchronized(REJECTIONS){ REJECTIONS.put(row.optString("id"), reason); }
            }
        }
        Collections.sort(playable, (a,b) -> Long.compare(a.optLong("epKey",Long.MAX_VALUE),b.optLong("epKey",Long.MAX_VALUE)));
        JSONArray result = new JSONArray();
        for (JSONObject row : playable) result.put(row);
        return result;
    }

    static Set<String> allowedFiles(Context context, JSONObject row) throws Exception {
        File root = new File(context.getFilesDir(), "Downloads");
        File source = new File(row.optString("path"));
        requirePrivateFile(root, source);
        Set<String> files = new HashSet<>();
        files.add(source.getCanonicalPath());
        if ("hls".equals(row.optString("kind")) && "index.m3u8".equals(source.getName())) {
            // 旧版 HLS 包（index.m3u8 + 分片）保持兼容；0.1.22 起新下载是合成单文件，走下面单文件校验。
            File folder = source.getParentFile();
            if (!"index.m3u8".equals(source.getName()) || folder == null || !("hls-" + row.getString("id")).equals(folder.getName())) throw new IOException("离线包路径不正确");
            HlsPlaylist parsed;
            try (InputStream input = new FileInputStream(source)) { parsed = new HlsPlaylistParser().parse(Uri.parse(source.toURI().toASCIIString()), input); }
            if (!(parsed instanceof HlsMediaPlaylist)) throw new IOException("离线清单不是媒体播放列表");
            HlsMediaPlaylist playlist = (HlsMediaPlaylist) parsed;
            if (!playlist.hasEndTag || playlist.segments.isEmpty()) throw new IOException("离线清单不完整");
            for (HlsMediaPlaylist.Segment segment : playlist.segments) {
                addResource(folder, playlist.baseUri, segment.url, files);
                if (segment.initializationSegment != null) addResource(folder, playlist.baseUri, segment.initializationSegment.url, files);
                if (segment.fullSegmentEncryptionKeyUri != null) addResource(folder, playlist.baseUri, segment.fullSegmentEncryptionKeyUri, files);
            }
        } else if (!PhoneDownloadLibrary.isShareableCompletedFile(root, row.optString("status"), source.getAbsolutePath())) {
            throw new IOException("不支持的本地视频格式");
        }
        return files;
    }

    private static void addResource(File folder, String base, String resource, Set<String> files) throws Exception {
        java.net.URI resolved = new java.net.URI(base).resolve(resource);
        if (!"file".equalsIgnoreCase(resolved.getScheme()) || resolved.getAuthority() != null || resolved.getQuery() != null || resolved.getFragment() != null) throw new IOException("离线包引用了包外或远程资源");
        File child = new File(resolved);
        requirePrivateFile(folder, child);
        files.add(child.getCanonicalPath());
    }

    static void requirePrivateFile(File root, File file) throws Exception {
        if (!root.isDirectory()) throw new IOException("下载目录不存在");
        if (!file.isFile()) throw new IOException("本集文件缺失");
        if (file.length() <= 0) throw new IOException("本集文件为空");
        if (!file.getCanonicalPath().startsWith(root.getCanonicalPath() + File.separator)) throw new IOException("本集文件不在下载目录内");
        // Scope the symlink walk to the download root itself (inclusive) and below. Ancestors above the
        // root belong to the OS app-data layout (e.g. /data/user/0 is a symlink on real phones) and must
        // not condemn every file; canonical containment above already pins the resolved target inside.
        File rootAbs = root.getAbsoluteFile();
        File stop = rootAbs.getParentFile();
        File node = file.getAbsoluteFile();
        while (node != null && !node.equals(stop)) {
            if (PhoneDownloadWorker.isSymbolicLink(node)) throw new IOException("符号链接文件不允许离线播放");
            if (node.equals(rootAbs)) break;
            node = node.getParentFile();
        }
    }
}
