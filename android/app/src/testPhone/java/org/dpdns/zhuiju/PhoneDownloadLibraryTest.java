package org.dpdns.zhuiju;

import static org.junit.Assert.*;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import java.io.File;
import java.nio.file.Files;

@RunWith(RobolectricTestRunner.class)
public class PhoneDownloadLibraryTest {
    private JSONObject item(String show,String title,String ep,String status,String path,long bytes)throws Exception {
        return new JSONObject().put("showId",show).put("title",title).put("epKey",ep).put("epLabel","第"+ep+"集")
                .put("status",status).put("path",path).put("received",bytes).put("total",bytes).put("cover","");
    }

    @Test public void groupsEpisodesAndPinsShowsWithActiveTasks() throws Exception {
        JSONArray rows=new JSONArray().put(item("b","乙剧","2","done","",11))
                .put(item("a","甲剧","10","running","",12)).put(item("a","甲剧","2","done","",13));
        JSONArray groups=PhoneDownloadLibrary.group(rows);
        assertEquals(2,groups.length());
        assertEquals("甲剧",groups.getJSONObject(0).getString("title"));
        JSONArray episodes=groups.getJSONObject(0).getJSONArray("episodes");
        assertEquals("running",episodes.getJSONObject(0).getString("status"));
        assertEquals("2",episodes.getJSONObject(1).getString("epKey"));
    }

    @Test public void completedShareFileMustBelongToPrivateDownloadsAndSupportedType() throws Exception {
        File root=Files.createTempDirectory("library").toFile();
        File downloads=new File(root,"files/Downloads");assertTrue(downloads.mkdirs());
        File mp4=new File(downloads,"one.mp4");Files.write(mp4.toPath(),new byte[]{1});
        assertTrue(PhoneDownloadLibrary.isShareableCompletedFile(downloads,"done",mp4.getAbsolutePath()));
        assertFalse(PhoneDownloadLibrary.isShareableCompletedFile(downloads,"running",mp4.getAbsolutePath()));
        File other=new File(root,"outside.mp4");Files.write(other.toPath(),new byte[]{1});
        assertFalse(PhoneDownloadLibrary.isShareableCompletedFile(downloads,"done",other.getAbsolutePath()));
        File hls=new File(downloads,"index.m3u8");Files.write(hls.toPath(),new byte[]{1});
        assertFalse(PhoneDownloadLibrary.isShareableCompletedFile(downloads,"done",hls.getAbsolutePath()));
    }

    @Test public void failedDeleteKeepsAnExplicitRetryMessage(){assertTrue(PhoneDownloadLibraryActivity.deleteFailureMessage(false).contains("任务记录已保留"));assertEquals("",PhoneDownloadLibraryActivity.deleteFailureMessage(true));}

    @Test public void onlyLeftwardHorizontalSwipeTriggersDelete(){assertTrue(PhoneDownloadLibraryActivity.isDeleteSwipe(-180,20));assertFalse(PhoneDownloadLibraryActivity.isDeleteSwipe(180,20));assertFalse(PhoneDownloadLibraryActivity.isDeleteSwipe(-180,170));}

    @Test public void diskUsageUsesFilesRatherThanTaskRecordedSize() throws Exception {
        File root=Files.createTempDirectory("library-size").toFile();
        File episode=new File(root,"episode.mp4");Files.write(episode.toPath(),new byte[17]);
        assertEquals(17,PhoneDownloadLibrary.actualBytes(root));
    }
}
