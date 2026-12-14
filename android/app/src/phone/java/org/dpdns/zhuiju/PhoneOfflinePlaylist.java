package org.dpdns.zhuiju;

import android.content.Context;
import android.net.Uri;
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

    static JSONArray load(Context context, JSONArray rows, String showId) throws JSONException {
        List<JSONObject> playable = new ArrayList<>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null || !showId.equals(row.optString("showId")) || !"done".equals(row.optString("status"))) continue;
            try {
                allowedFiles(context, row);
                playable.add(new JSONObject(row.toString()));
            } catch (Exception ignored) { /* A deleted, partial, or unsafe local item is not playable. */ }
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
            if (!"index.m3u8".equals(source.getName()) || folder == null || !("hls-" + row.getString("id")).equals(folder.getName())) throw new IOException("Invalid offline package");
            HlsPlaylist parsed;
            try (InputStream input = new FileInputStream(source)) { parsed = new HlsPlaylistParser().parse(Uri.parse(source.toURI().toASCIIString()), input); }
            if (!(parsed instanceof HlsMediaPlaylist)) throw new IOException("Not a local media playlist");
            HlsMediaPlaylist playlist = (HlsMediaPlaylist) parsed;
            if (!playlist.hasEndTag || playlist.segments.isEmpty()) throw new IOException("Incomplete local playlist");
            for (HlsMediaPlaylist.Segment segment : playlist.segments) {
                addResource(folder, playlist.baseUri, segment.url, files);
                if (segment.initializationSegment != null) addResource(folder, playlist.baseUri, segment.initializationSegment.url, files);
                if (segment.fullSegmentEncryptionKeyUri != null) addResource(folder, playlist.baseUri, segment.fullSegmentEncryptionKeyUri, files);
            }
        } else if (!PhoneDownloadLibrary.isShareableCompletedFile(root, row.optString("status"), source.getAbsolutePath())) {
            throw new IOException("Unsupported local video");
        }
        return files;
    }

    private static void addResource(File folder, String base, String resource, Set<String> files) throws Exception {
        java.net.URI resolved = new java.net.URI(base).resolve(resource);
        if (!"file".equalsIgnoreCase(resolved.getScheme()) || resolved.getAuthority() != null || resolved.getQuery() != null || resolved.getFragment() != null) throw new IOException("Nonlocal HLS resource");
        File child = new File(resolved);
        requirePrivateFile(folder, child);
        files.add(child.getCanonicalPath());
    }

    static void requirePrivateFile(File root, File file) throws Exception {
        if (!root.isDirectory() || !file.isFile() || file.length() <= 0 || !file.getCanonicalPath().startsWith(root.getCanonicalPath() + File.separator)) throw new IOException("Missing or nonprivate local file");
        // Check the actual spelling as well as canonical containment: a link must not silently alias another task.
        File node = file.getAbsoluteFile();
        while (node != null) {
            if (PhoneDownloadWorker.isSymbolicLink(node)) throw new IOException("Linked local file");
            node = node.getParentFile();
        }
    }
}
