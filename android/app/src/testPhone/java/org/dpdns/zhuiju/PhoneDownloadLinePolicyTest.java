package org.dpdns.zhuiju;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import static org.junit.Assert.assertEquals;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class PhoneDownloadLinePolicyTest {
    private static JSONObject sharedTable() throws Exception {
        Path cursor = Paths.get(System.getProperty("user.dir")).toAbsolutePath();
        while (cursor != null) {
            Path candidate = cursor.resolve("ios/Tests/Fixtures/download-line-policy-cases.json");
            if (Files.exists(candidate)) {
                return new JSONObject(new String(Files.readAllBytes(candidate), StandardCharsets.UTF_8));
            }
            cursor = cursor.getParent();
        }
        throw new IllegalStateException("shared download line policy table not found");
    }

    @Test public void sharedRuleTableOrdersByCategoryAndStableSourceOrder() throws Exception {
        JSONObject table = sharedTable();
        JSONArray ordered = PhoneDownloadLinePolicy.orderedArray(table.getJSONArray("cases"));
        JSONArray expected = table.getJSONArray("orderedProviders");
        assertEquals(expected.length(), ordered.length());
        for (int i = 0; i < expected.length(); i++) {
            assertEquals(expected.getString(i), ordered.getJSONObject(i).getString("provider"));
        }
    }
}
