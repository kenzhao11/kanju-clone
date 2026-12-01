package org.dpdns.zhuiju;

public final class PlaybackSpeeds {
    private PlaybackSpeeds() { }

    public static float[] values() { return new float[] {1f, 1.5f, 2f, 2.5f, 3f}; }

    public static String[] labels() { return new String[] {"1 倍", "1.5 倍", "2 倍", "2.5 倍", "3 倍"}; }

    public static float normalize(float requested) {
        for (float speed : values()) if (speed == requested) return speed;
        return 1f;
    }

    public static int indexOf(float requested) {
        float normalized = normalize(requested);
        float[] speeds = values();
        for (int index = 0; index < speeds.length; index++) if (speeds[index] == normalized) return index;
        return 0;
    }
}
