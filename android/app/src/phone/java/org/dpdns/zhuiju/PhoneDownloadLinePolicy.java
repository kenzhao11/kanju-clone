package org.dpdns.zhuiju;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/** Download-only, stable official-1080-first ordering. Playback routing is intentionally untouched. */
final class PhoneDownloadLinePolicy {
    private PhoneDownloadLinePolicy() { }

    static int quality(JSONObject line) {
        int explicit = line.optInt("quality", 0);
        if (explicit > 0) return explicit;
        String label = line.optString("label", "");
        if (label.matches("(?i).*?(4K|UHD).*")) return 2160;
        java.util.regex.Matcher matcher = java.util.regex.Pattern.compile("(\\d{3,4})\\s*[pP]?").matcher(label);
        if (matcher.find()) try { return Integer.parseInt(matcher.group(1)); } catch (NumberFormatException ignored) { }
        return label.matches("(?i).*(高清|HD).*") ? 720 : 0;
    }

    static int category(JSONObject line) {
        String label = line.optString("label", "");
        if (label.contains("官方") && quality(line) == 1080) return 0;
        if (quality(line) == 1080) return 1;
        if (label.contains("官方")) return 2;
        return 3;
    }

    static List<JSONObject> ordered(JSONArray input) {
        List<JSONObject> lines = new ArrayList<>();
        if (input != null) for (int i = 0; i < input.length(); i++) {
            JSONObject line = input.optJSONObject(i);
            if (line != null) lines.add(line);
        }
        // Java's List.sort is stable: equal categories retain endpoint order.
        Collections.sort(lines, new Comparator<JSONObject>() {
            @Override public int compare(JSONObject left, JSONObject right) {
                return Integer.compare(category(left), category(right));
            }
        });
        return lines;
    }

    static JSONArray orderedArray(JSONArray input) {
        JSONArray result = new JSONArray();
        for (JSONObject line : ordered(input)) result.put(line);
        return result;
    }
}
