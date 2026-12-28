package org.dpdns.zhuiju;

import android.media.MediaCodec;
import android.media.MediaFormat;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;

/** Robolectric remux adapter. Android codec behavior is verified on-device. */
final class PhoneTestRemuxFactory implements HlsDownloadEngine.RemuxFactory {
    private static MediaFormat format(String mime) {
        MediaFormat format=new MediaFormat();format.setString(MediaFormat.KEY_MIME,mime);format.setInteger(MediaFormat.KEY_WIDTH,320);format.setInteger(MediaFormat.KEY_HEIGHT,180);
        format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE,64*1024);
        return format;
    }
    @Override public HlsDownloadEngine.RemuxReader reader(File source) {
        return new HlsDownloadEngine.RemuxReader() {
            private final MediaFormat[] formats={format("video/avc"),format("audio/mp4a-latm")};
            private int sample;
            private final List<Integer> selected=new ArrayList<>();
            @Override public int trackCount(){return formats.length;}
            @Override public MediaFormat trackFormat(int index){return formats[index];}
            @Override public void selectTrack(int index){selected.add(index);}
            @Override public int sampleTrackIndex(){return sample<4?sample%2:-1;}
            @Override public int readSample(ByteBuffer buffer){buffer.put((byte)(sample+1));return 1;}
            @Override public long sampleTimeUs(){return sample<2?1000:500;}
            @Override public int sampleFlags(){return MediaCodec.BUFFER_FLAG_KEY_FRAME;}
            @Override public boolean advance(){sample++;return sample<4;}
            @Override public void release(){}
        };
    }
    @Override public HlsDownloadEngine.RemuxWriter writer(File target) {
        return new HlsDownloadEngine.RemuxWriter() {
            private int writes;
            @Override public int addTrack(MediaFormat format){return format.getString(MediaFormat.KEY_MIME).startsWith("video/")?10:11;}
            @Override public void start(){}
            @Override public void writeSample(int track,ByteBuffer buffer,MediaCodec.BufferInfo info){writes++;}
            @Override public void stop(){try{Files.write(target.toPath(),new byte[]{0,0,0,8,'f','t','y','p'});}catch(Exception failure){throw new IllegalStateException(failure);}}
            @Override public void release(){}
        };
    }
}
