package org.dpdns.zhuiju;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.*;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.widget.*;
import androidx.media3.common.*;
import androidx.media3.datasource.*;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.*;
import java.io.*;
import java.util.*;
import org.json.*;

/** Native Phone-only playback, with no network-capable data source. */
@androidx.annotation.OptIn(markerClass=androidx.media3.common.util.UnstableApi.class)
public final class PhoneOfflinePlayerActivity extends Activity {
    static final float[] SPEEDS = {0.5f,0.75f,1f,1.25f,1.5f,1.75f,2f,2.5f,3f};
    interface Engine {
        void load(JSONObject episode, long position) throws Exception;
        void play(); void pause(); void seek(long position); void speed(float speed);
        long position(); long duration(); boolean playing(); void release();
    }
    interface EngineFactory { Engine create(PhoneOfflinePlayerActivity owner, PlayerView view); }
    private static EngineFactory testFactory;
    static void setEngineFactoryForTests(EngineFactory factory) { testFactory = factory; }
    private Engine engine;
    private PlayerView video;
    private JSONArray episodes = new JSONArray();
    private int index = -1, mode;
    private boolean fullscreen, scrubbing, completed, released;
    private boolean rotationBlocked;
    private OrientationEventListener orientationListener;
    private float speed;
    private LinearLayout root, controls;
    private FrameLayout stage;
    private ListView list;
    private TextView title, clock, error;
    private Button previous, next, speedButton, modeButton, fullscreenButton;
    private SeekBar progress;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable ticker = new Runnable() { public void run() { if (released) return; updateProgress(); saveProgress(); handler.postDelayed(this,1000); } };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        buildLayout();
        rotationBlocked=state!=null&&state.getBoolean("rotationBlocked",false);
        orientationListener=new OrientationEventListener(this){@Override public void onOrientationChanged(int angle){onDeviceAngle(angle);}};
        if(Build.VERSION.SDK_INT>=33)getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,this::onBackPressed);
        try (PhoneDownloadQueue queue = new PhoneDownloadQueue(this,false)) {
            String wanted = getIntent().getStringExtra("id");
            JSONArray rows = queue.snapshot(); String show = null;
            for (int i=0;i<rows.length();i++) if (rows.getJSONObject(i).optString("id").equals(wanted)) show=rows.getJSONObject(i).optString("showId");
            if (show == null) throw new IOException("下载记录不存在");
            episodes = PhoneOfflinePlaylist.load(this,rows,show);
            String selected = state == null ? wanted : state.getString("id",wanted);
            for (int i=0;i<episodes.length();i++) if (selected.equals(episodes.getJSONObject(i).optString("id"))) index=i;
            if(index<0) throw new IOException("本集文件缺失或尚未完成");
            engine = testFactory == null ? new MediaEngine(this,video) : testFactory.create(this,video);
            speed = savedSpeed();
            mode = state == null ? 0 : state.getInt("mode",0);
            loadCurrent();
            if(state != null && !state.getBoolean("playing",true)) engine.pause();
            setFullscreen(state != null ? state.getBoolean("fullscreen",false) : getResources().getConfiguration().orientation==Configuration.ORIENTATION_LANDSCAPE,false);
        } catch (Exception failure) { showError("无法离线播放："+failure.getMessage()); }
    }

    static long resumePosition(long saved,long duration){return saved>5000&&saved<duration-10000?saved:0;}
    void onDeviceAngle(int angle){
        if(angle<0||engine==null||released)return;
        boolean portrait=angle<=25||angle>=335;
        boolean landscape=angle>=65&&angle<=115||angle>=245&&angle<=295;
        if(portrait){rotationBlocked=false;if(fullscreen)setFullscreen(false,true);rotationBlocked=false;setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR);}
        else if(landscape&&!rotationBlocked&&!fullscreen)setFullscreen(true,true);
    }
    private SharedPreferences preferences() { return getSharedPreferences("phone-offline-player",MODE_PRIVATE); }
    private JSONObject current() { return index<0?null:episodes.optJSONObject(index); }
    private String progressKey(JSONObject item) { return "progress:"+Uri.encode(item.optString("showId"))+"|"+Uri.encode(item.optString("epKey")); }
    private float savedSpeed() { float value=preferences().getFloat("kj-speed",1f);for(float candidate:SPEEDS)if(candidate==value)return value;return 1f; }
    private int dp(int value) { return Math.round(value*getResources().getDisplayMetrics().density); }
    private Button button(String text,String tag,LinearLayout parent,Runnable action) { Button b=new Button(this);b.setText(text);b.setTag(tag);b.setTextSize(12);b.setOnClickListener(v->action.run());parent.addView(b,new LinearLayout.LayoutParams(0,dp(48),1));return b; }
    private void buildLayout() {
        root=new LinearLayout(this);root.setOrientation(LinearLayout.VERTICAL);root.setBackgroundColor(android.graphics.Color.BLACK);
        title=new TextView(this);title.setTextColor(-1);title.setPadding(dp(12),dp(8),dp(12),dp(8));root.addView(title);
        stage=new FrameLayout(this);video=new PlayerView(this);video.setUseController(false);stage.addView(video,new FrameLayout.LayoutParams(-1,-1));root.addView(stage);
        controls=new LinearLayout(this);controls.setOrientation(LinearLayout.VERTICAL);root.addView(controls);
        LinearLayout top=new LinearLayout(this);controls.addView(top);
        button("返回","offline-back",top,this::onBackPressed);
        modeButton=button("默认","offline-mode",top,()->{mode=(mode+1)%3;applyMode();});
        fullscreenButton=button("全屏","offline-fullscreen",top,()->setFullscreen(!fullscreen,true));
        clock=new TextView(this);clock.setTextColor(-1);clock.setTag("offline-clock");controls.addView(clock);
        progress=new SeekBar(this);progress.setTag("offline-progress");progress.setMax(1000);controls.addView(progress);
        progress.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener(){public void onStartTrackingTouch(SeekBar b){scrubbing=true;}public void onProgressChanged(SeekBar b,int p,boolean user){}public void onStopTrackingTouch(SeekBar b){if(engine!=null&&engine.duration()>0){completed=false;engine.seek(engine.duration()*b.getProgress()/1000);saveProgress();}scrubbing=false;}});
        LinearLayout actions=new LinearLayout(this);controls.addView(actions);
        button("播放/暂停","offline-play",actions,()->{if(engine==null)return;if(engine.playing()){engine.pause();saveProgress();}else{completed=false;engine.play();}});
        previous=button("上一集","offline-previous",actions,()->select(index-1));
        next=button("下一集","offline-next",actions,()->select(index+1));
        speedButton=button("1x","offline-speed",actions,this::chooseSpeed);
        button("选集","offline-episodes",actions,this::chooseEpisode);
        error=new TextView(this);error.setTextColor(-1);error.setTag("offline-error");controls.addView(error);
        list=new ListView(this);list.setTag("offline-list");list.setOnItemClickListener((p,v,pos,id)->select(pos));root.addView(list,new LinearLayout.LayoutParams(-1,0,1));
        setContentView(root);applyStageSize();
    }

    private void loadCurrent() throws Exception { loadAt(index); }
    private void loadAt(int selected) throws Exception {
        JSONObject item=episodes.optJSONObject(selected);if(item==null||engine==null)return;
        PhoneOfflinePlaylist.allowedFiles(this,item); // Validate before changing identity or the loaded media.
        try { engine.load(item,preferences().getLong(progressKey(item),0)); }
        catch(Exception failure) { engine.release();engine=null;throw failure; } // A partial load must never be resumable under another identity.
        index=selected;completed=false;error.setText("");
        engine.speed(speed);engine.play();
        title.setText(item.optString("title")+" · "+item.optString("epLabel"));speedButton.setText(speed+"x");applyMode();
        previous.setEnabled(index>0);next.setEnabled(index+1<episodes.length());
        list.setAdapter(new ArrayAdapter<>(this,android.R.layout.simple_list_item_1,episodeLabels()));
    }
    private String[] episodeLabels(){String[] labels=new String[episodes.length()];for(int i=0;i<labels.length;i++)labels[i]=(i==index?"▶ ":"")+episodes.optJSONObject(i).optString("epLabel");return labels;}
    private void select(int selected){if(selected<0||selected>=episodes.length()||selected==index)return;saveProgress();try{loadAt(selected);}catch(Exception e){if(engine!=null)engine.pause();showError("离线文件不可用，请返回片库检查");}}
    private void chooseEpisode(){new AlertDialog.Builder(this).setTitle("选集（仅本地已完成）").setItems(episodeLabels(),(d,p)->select(p)).setNegativeButton("取消",null).show();}
    private void chooseSpeed(){String[] labels=new String[SPEEDS.length];for(int i=0;i<labels.length;i++)labels[i]=SPEEDS[i]+"x";new AlertDialog.Builder(this).setTitle("播放倍速").setItems(labels,(d,p)->{speed=SPEEDS[p];preferences().edit().putFloat("kj-speed",speed).apply();if(engine!=null)engine.speed(speed);speedButton.setText(labels[p]);}).setNegativeButton("取消",null).show();}
    private void applyMode(){int[] modes={AspectRatioFrameLayout.RESIZE_MODE_FIT,AspectRatioFrameLayout.RESIZE_MODE_FILL,AspectRatioFrameLayout.RESIZE_MODE_ZOOM};mode=Math.max(0,Math.min(2,mode));video.setResizeMode(modes[mode]);modeButton.setText(new String[]{"默认","拉伸","平铺"}[mode]);}
    private void updateProgress(){if(engine==null)return;long duration=engine.duration(),position=engine.position();clock.setText(time(position)+" / "+time(duration));if(!scrubbing)progress.setProgress(duration>0?(int)Math.min(1000,position*1000/duration):0);}
    private static String time(long ms){long s=Math.max(0,ms)/1000;return String.format(Locale.ROOT,"%02d:%02d",s/60,s%60);}
    private void saveProgress(){JSONObject item=current();if(engine==null||item==null||released)return;preferences().edit().putLong(progressKey(item),completed?0:Math.max(0,engine.position())).apply();}
    void playbackEnded(){if(engine==null||released)return;completed=true;saveProgress();if(index+1<episodes.length())select(index+1);else{engine.pause();engine.seek(0);updateProgress();}}
    private void showError(String message){error.setText(message);}

    private void setFullscreen(boolean on,boolean explicit){fullscreen=on;fullscreenButton.setText(on?"退出全屏":"全屏");list.setVisibility(on?View.GONE:View.VISIBLE);title.setVisibility(on?View.GONE:View.VISIBLE);if(on)getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);if(explicit){rotationBlocked=!on;setRequestedOrientation(on?ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE:ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);}applyStageSize();}
    private void applyStageSize(){if(stage==null)return;root.removeView(stage);root.addView(stage,1,new LinearLayout.LayoutParams(-1,fullscreen?0:Math.round(getResources().getDisplayMetrics().widthPixels*9f/16f),fullscreen?1:0));}
    @Override public void onConfigurationChanged(Configuration config){super.onConfigurationChanged(config);if(!rotationBlocked)setFullscreen(config.orientation==Configuration.ORIENTATION_LANDSCAPE,false);applyStageSize();}
    @Override public void onBackPressed(){if(fullscreen){setFullscreen(false,true);return;}saveProgress();finish();}
    @Override protected void onStart(){super.onStart();released=false;if(orientationListener!=null&&orientationListener.canDetectOrientation())orientationListener.enable();if(engine!=null)handler.post(ticker);}
    @Override protected void onStop(){if(orientationListener!=null)orientationListener.disable();handler.removeCallbacks(ticker);saveProgress();if(engine!=null)engine.pause();super.onStop();}
    @Override protected void onSaveInstanceState(Bundle state){saveProgress();JSONObject item=current();if(item!=null)state.putString("id",item.optString("id"));state.putBoolean("fullscreen",fullscreen);state.putBoolean("rotationBlocked",rotationBlocked);state.putBoolean("playing",engine!=null&&engine.playing());state.putInt("mode",mode);super.onSaveInstanceState(state);}
    @Override protected void onDestroy(){handler.removeCallbacks(ticker);saveProgress();released=true;if(engine!=null)engine.release();video.setPlayer(null);super.onDestroy();}

    /** Only explicitly validated local files can be opened, including all HLS subresources. */
    static DataSource.Factory localSource(Context context,Set<String> allowed){return ()->new DataSource(){
        private final FileDataSource fileSource=new FileDataSource();
        public void addTransferListener(TransferListener listener){fileSource.addTransferListener(listener);}
        public int read(byte[] buffer,int offset,int length)throws IOException{return fileSource.read(buffer,offset,length);}
        public Uri getUri(){return fileSource.getUri();}
        public void close()throws IOException{fileSource.close();}
        @Override public long open(DataSpec spec)throws IOException {
            try{if(!"file".equals(spec.uri.getScheme())||!android.text.TextUtils.isEmpty(spec.uri.getAuthority())||spec.uri.getQuery()!=null||spec.uri.getFragment()!=null)throw new IOException("Offline only");File file=new File(spec.uri.getPath());PhoneOfflinePlaylist.requirePrivateFile(new File(context.getFilesDir(),"Downloads"),file);if(!allowed.contains(file.getCanonicalPath()))throw new IOException("File outside playlist");}
            catch(Exception e){throw new IOException("Rejected offline source",e);}
            return fileSource.open(spec);
        }
    };}
    private static final class MediaEngine implements Engine {
        private final PhoneOfflinePlayerActivity owner;private final ExoPlayer player;private long pendingResume;
        MediaEngine(PhoneOfflinePlayerActivity owner,PlayerView view){this.owner=owner;player=new ExoPlayer.Builder(owner).build();player.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(),true);player.setHandleAudioBecomingNoisy(true);view.setPlayer(player);player.addListener(new Player.Listener(){@Override public void onPlaybackStateChanged(int state){if(state==Player.STATE_READY&&pendingResume>0){long target=resumePosition(pendingResume,player.getDuration());if(target>0)player.seekTo(target);pendingResume=0;}if(state==Player.STATE_ENDED)owner.playbackEnded();}@Override public void onPlayerError(PlaybackException error){owner.showError("离线播放失败，请返回片库检查文件");}});}
        public void load(JSONObject item,long position)throws Exception{pendingResume=position;String mediaPath=item.getString("path");MediaItem media=new MediaItem.Builder().setMediaId(item.getString("id")).setUri(Uri.fromFile(new File(mediaPath))).setMimeType(mediaPath.toLowerCase(java.util.Locale.ROOT).endsWith(".m3u8")?MimeTypes.APPLICATION_M3U8:null).build();DefaultMediaSourceFactory factory=new DefaultMediaSourceFactory(localSource(owner,PhoneOfflinePlaylist.allowedFiles(owner,item)));player.setMediaSource(factory.createMediaSource(media));player.prepare();}
        public void play(){player.play();}public void pause(){player.pause();}public void seek(long p){pendingResume=0;player.seekTo(p);}public void speed(float s){player.setPlaybackSpeed(s);}public long position(){return pendingResume>0?pendingResume:player.getCurrentPosition();}public long duration(){return Math.max(0,player.getDuration());}public boolean playing(){return player.getPlayWhenReady();}public void release(){player.release();}
    }
}
