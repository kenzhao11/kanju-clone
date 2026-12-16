package org.dpdns.zhuiju;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.*;
import android.hardware.display.DisplayManager;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.*;
import android.util.Log;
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
    private PowerManager.WakeLock castWakeLock;
    private DisplayManager.DisplayListener castDisplayListener;
    private PlayerView video;
    private JSONArray episodes = new JSONArray();
    private int index = -1, mode;
    private boolean fullscreen, scrubbing, completed, released;
    private boolean rotationBlocked;
    private boolean manualFullscreen;
    private OrientationEventListener orientationListener;
    private float speed;
    private LinearLayout root, controls;
    private FrameLayout stage;
    private ListView list;
    private TextView title, clock, error, playButton;
    private TextView previous, next, speedButton, modeButton, fullscreenButton;
    private SeekBar progress;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable hideControls = new Runnable() { public void run() { if (engine != null && engine.playing() && !released) controls.setVisibility(View.GONE); } };
    private final Runnable ticker = new Runnable() { public void run() { if (released) return; updateProgress(); saveProgress(); syncKeepScreenOn(); handler.postDelayed(this,1000); } };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        buildLayout();
        rotationBlocked=state!=null&&state.getBoolean("rotationBlocked",false);
        manualFullscreen=state!=null&&state.getBoolean("manualFullscreen",false);
        orientationListener=new OrientationEventListener(this){@Override public void onOrientationChanged(int angle){onDeviceAngle(angle);}};
        registerCastDisplayListener();
        if(Build.VERSION.SDK_INT>=33)getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,this::onBackPressed);
        try (PhoneDownloadQueue queue = new PhoneDownloadQueue(this,false)) {
            String wanted = getIntent().getStringExtra("id");
            JSONArray rows = queue.snapshot(); String show = null;
            for (int i=0;i<rows.length();i++) if (rows.getJSONObject(i).optString("id").equals(wanted)) show=rows.getJSONObject(i).optString("showId");
            if (show == null) throw new IOException("下载记录不存在");
            episodes = PhoneOfflinePlaylist.load(this,rows,show);
            String selected = state == null ? wanted : state.getString("id",wanted);
            for (int i=0;i<episodes.length();i++) if (selected.equals(episodes.getJSONObject(i).optString("id"))) index=i;
            if(index<0){String reason=PhoneOfflinePlaylist.rejectionReason(wanted);throw new IOException(reason!=null?reason:"本集文件缺失或尚未完成");}
            engine = testFactory == null ? new MediaEngine(this,video) : testFactory.create(this,video);
            speed = savedSpeed();
            mode = state == null ? 0 : state.getInt("mode",0);
            loadCurrent();
            if(state != null && !state.getBoolean("playing",true)) engine.pause();
            syncKeepScreenOn();
            setFullscreen(state != null ? state.getBoolean("fullscreen",false) : getResources().getConfiguration().orientation==Configuration.ORIENTATION_LANDSCAPE,false);
        } catch (Exception failure) { Log.w("ZhuijuOffline","open failed reason="+failure);showError("无法离线播放："+(failure.getMessage()!=null?failure.getMessage():"未知原因")); }
    }

    static long resumePosition(long saved,long duration){return saved>5000&&saved<duration-10000?saved:0;}
    void onDeviceAngle(int angle){
        if(angle<0||engine==null||released)return;
        boolean portrait=angle<=25||angle>=335;
        boolean landscape=angle>=65&&angle<=115||angle>=245&&angle<=295;
        if(portrait){
            // A fullscreen the user tapped must stay held until they exit it or go back,
            // even while the device itself is still portrait (the lock takes a moment
            // to rotate). Only an auto-entered fullscreen follows the device back.
            if(manualFullscreen)return;
            rotationBlocked=false;if(fullscreen)setFullscreen(false,true);rotationBlocked=false;setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR);}
        else if(landscape&&!rotationBlocked&&!fullscreen&&!manualFullscreen)setFullscreen(true,true);
    }
    private SharedPreferences preferences() { return getSharedPreferences("phone-offline-player",MODE_PRIVATE); }
    private JSONObject current() { return index<0?null:episodes.optJSONObject(index); }
    private String progressKey(JSONObject item) { return "progress:"+Uri.encode(item.optString("showId"))+"|"+Uri.encode(item.optString("epKey")); }
    private float savedSpeed() { float value=preferences().getFloat("kj-speed",1f);for(float candidate:SPEEDS)if(candidate==value)return value;return 1f; }
    private int dp(int value) { return Math.round(value*getResources().getDisplayMetrics().density); }
    // Overlay controls are plain transparent TextViews (white glyphs on translucent bars),
    // never system Buttons: no grey chrome over the video, matching the iOS offline player.
    private TextView ctl(String text,String tag,ViewGroup parent,Runnable action,int sp,boolean weight){
        TextView t=new TextView(this);t.setText(text);t.setTag(tag);t.setTextColor(-1);t.setTextSize(sp);t.setGravity(Gravity.CENTER);t.setBackgroundColor(android.graphics.Color.TRANSPARENT);t.setPadding(dp(8),dp(6),dp(8),dp(6));t.setMinimumWidth(dp(44));t.setMinimumHeight(dp(44));t.setClickable(true);t.setFocusable(true);t.setOnClickListener(v->action.run());
        parent.addView(t,weight?new LinearLayout.LayoutParams(0,-2,1):new LinearLayout.LayoutParams(-2,-2));
        return t;
    }
    private void setControlsVisible(boolean visible){if(controls==null)return;controls.setVisibility(visible?View.VISIBLE:View.GONE);handler.removeCallbacks(hideControls);if(visible&&engine!=null&&engine.playing())handler.postDelayed(hideControls,4000);}
    private void toggleControls(){setControlsVisible(controls.getVisibility()!=View.VISIBLE);}
    private void syncPlayGlyph(){if(playButton!=null)playButton.setText(engine!=null&&engine.playing()?"❚❚":"▶");}
    // REG-046：播放中保持屏幕常亮（30 秒自动锁屏不得熄屏暂停/断系统镜像投屏），暂停/播完/退出去掉；
    // 投屏中进后台/锁屏额外持 PARTIAL_WAKE_LOCK 让解码在熄屏下继续（见 onStop 的 shouldPauseOnStop）。
    private void syncKeepScreenOn(){
        boolean playing=engine!=null&&engine.playing()&&!released;
        boolean casting=playing&&PhoneCastDisplay.hasMirroringOrExternalDisplay(this);
        if(playing){getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);if(video!=null)video.setKeepScreenOn(true);}
        else{getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);if(video!=null)video.setKeepScreenOn(false);}
        if(casting)acquireCastWakeLock();else releaseCastWakeLock();
    }
    private void acquireCastWakeLock(){
        if(castWakeLock==null){PowerManager pm=(PowerManager)getSystemService(Context.POWER_SERVICE);if(pm==null)return;castWakeLock=pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"zhuiju:cast-playback");castWakeLock.setReferenceCounted(false);}
        if(!castWakeLock.isHeld())castWakeLock.acquire();
    }
    private void releaseCastWakeLock(){if(castWakeLock!=null&&castWakeLock.isHeld())castWakeLock.release();}
    private void registerCastDisplayListener(){
        if(castDisplayListener!=null)return;
        DisplayManager dm=(DisplayManager)getSystemService(Context.DISPLAY_SERVICE);if(dm==null)return;
        castDisplayListener=new DisplayManager.DisplayListener(){public void onDisplayAdded(int id){syncKeepScreenOn();}public void onDisplayRemoved(int id){syncKeepScreenOn();}public void onDisplayChanged(int id){syncKeepScreenOn();}};
        dm.registerDisplayListener(castDisplayListener,handler);
    }
    private void unregisterCastDisplayListener(){
        if(castDisplayListener==null)return;
        DisplayManager dm=(DisplayManager)getSystemService(Context.DISPLAY_SERVICE);
        if(dm!=null)try{dm.unregisterDisplayListener(castDisplayListener);}catch(RuntimeException ignored){}
        castDisplayListener=null;
    }
    private void buildLayout() {
        root=new LinearLayout(this);root.setOrientation(LinearLayout.VERTICAL);root.setBackgroundColor(android.graphics.Color.BLACK);
        stage=new FrameLayout(this);stage.setTag("offline-stage");stage.setOnClickListener(v->toggleControls());video=new PlayerView(this);video.setUseController(false);stage.addView(video,new FrameLayout.LayoutParams(-1,-1));root.addView(stage);
        controls=new LinearLayout(this);controls.setOrientation(LinearLayout.VERTICAL);controls.setTag("offline-controls");controls.setOnClickListener(v->toggleControls());stage.addView(controls,new FrameLayout.LayoutParams(-1,-1));
        LinearLayout top=new LinearLayout(this);top.setOrientation(LinearLayout.HORIZONTAL);top.setGravity(Gravity.CENTER_VERTICAL);top.setBackgroundColor(android.graphics.Color.argb(128,0,0,0));controls.addView(top,new LinearLayout.LayoutParams(-1,-2));
        ctl("‹","offline-back",top,this::onBackPressed,26,false);
        title=new TextView(this);title.setTag("offline-title");title.setTextColor(-1);title.setTextSize(14);title.setSingleLine(true);title.setEllipsize(android.text.TextUtils.TruncateAt.END);top.addView(title,new LinearLayout.LayoutParams(0,-2,1));
        modeButton=ctl("默认","offline-mode",top,()->{mode=(mode+1)%3;applyMode();},12,false);
        ctl("投屏","offline-cast",top,this::openCast,12,false);
        fullscreenButton=ctl("⛶","offline-fullscreen",top,()->{manualFullscreen=!fullscreen;setFullscreen(!fullscreen,true);},18,false);
        View spacer=new View(this);controls.addView(spacer,new LinearLayout.LayoutParams(-1,0,1));
        error=new TextView(this);error.setTextColor(android.graphics.Color.rgb(255,150,150));error.setTextSize(13);error.setTag("offline-error");error.setPadding(dp(16),dp(4),dp(16),dp(4));error.setVisibility(View.GONE);controls.addView(error,new LinearLayout.LayoutParams(-1,-2));
        // Bottom rows get explicit heights: with WRAP heights the real LinearLayout
        // measure stretched this bar (and its first row) to the whole stage height on
        // device, pushing the seek row to height 0 below the visible stage (S20 code38).
        LinearLayout bottom=new LinearLayout(this);bottom.setOrientation(LinearLayout.VERTICAL);bottom.setBackgroundColor(android.graphics.Color.argb(128,0,0,0));controls.addView(bottom,new LinearLayout.LayoutParams(-1,dp(96)));
        LinearLayout rowTop=new LinearLayout(this);rowTop.setOrientation(LinearLayout.HORIZONTAL);bottom.addView(rowTop,new LinearLayout.LayoutParams(-1,dp(48)));
        LinearLayout rowMain=new LinearLayout(this);rowMain.setOrientation(LinearLayout.HORIZONTAL);rowMain.setGravity(Gravity.CENTER_VERTICAL);bottom.addView(rowMain,new LinearLayout.LayoutParams(-1,dp(48)));
        playButton=ctl("▶","offline-play",rowMain,()->{if(engine==null)return;if(engine.playing()){engine.pause();saveProgress();syncPlayGlyph();}else{completed=false;engine.play();syncPlayGlyph();}syncKeepScreenOn();setControlsVisible(true);},20,false);playButton.setContentDescription("播放/暂停");
        progress=new SeekBar(this);progress.setTag("offline-progress");progress.setMax(1000);progress.setProgressTintList(android.content.res.ColorStateList.valueOf(android.graphics.Color.rgb(22,199,90)));progress.setThumbTintList(android.content.res.ColorStateList.valueOf(android.graphics.Color.WHITE));rowMain.addView(progress,new LinearLayout.LayoutParams(0,dp(44),1));
        progress.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener(){public void onStartTrackingTouch(SeekBar b){scrubbing=true;handler.removeCallbacks(hideControls);}public void onProgressChanged(SeekBar b,int p,boolean user){}public void onStopTrackingTouch(SeekBar b){if(engine!=null&&engine.duration()>0){completed=false;engine.seek(engine.duration()*b.getProgress()/1000);saveProgress();}scrubbing=false;setControlsVisible(true);}});
        clock=new TextView(this);clock.setTag("offline-clock");clock.setTextColor(-1);clock.setTextSize(12);clock.setTypeface(android.graphics.Typeface.MONOSPACE);clock.setSingleLine(true);clock.setText("0:00 / --:--");clock.setPadding(dp(4),0,dp(10),0);
        int clockWidth=(int)Math.ceil(clock.getPaint().measureText("0:00:00 / 0:00:00"))+clock.getPaddingLeft()+clock.getPaddingRight();
        rowMain.addView(clock,new LinearLayout.LayoutParams(clockWidth,-2));
        speedButton=ctl("1x","offline-speed",rowTop,this::chooseSpeed,12,false);
        View rowSpacer=new View(this);rowTop.addView(rowSpacer,new LinearLayout.LayoutParams(0,-2,1));
        previous=ctl("|◀","offline-previous",rowTop,()->select(index-1),15,false);
        next=ctl("▶|","offline-next",rowTop,()->select(index+1),15,false);
        ctl("选集","offline-episodes",rowTop,this::chooseEpisode,12,false);
        list=new ListView(this);list.setTag("offline-list");list.setBackgroundColor(android.graphics.Color.BLACK);list.setOnItemClickListener((p,v,pos,id)->select(pos));root.addView(list,new LinearLayout.LayoutParams(-1,0,1));
        setContentView(root);applyStageSize();
    }

    private void loadCurrent() throws Exception { loadAt(index); }
    private void loadAt(int selected) throws Exception {
        JSONObject item=episodes.optJSONObject(selected);if(item==null||engine==null)return;
        PhoneOfflinePlaylist.allowedFiles(this,item); // Validate before changing identity or the loaded media.
        try { engine.load(item,preferences().getLong(progressKey(item),0)); }
        catch(Exception failure) { engine.release();engine=null;throw failure; } // A partial load must never be resumable under another identity.
        index=selected;completed=false;error.setText("");error.setVisibility(View.GONE);
        engine.speed(speed);engine.play();
        title.setText(item.optString("title")+" · "+item.optString("epLabel"));speedButton.setText(speed+"x");applyMode();
        previous.setEnabled(index>0);previous.setAlpha(index>0?1f:0.35f);next.setEnabled(index+1<episodes.length());next.setAlpha(index+1<episodes.length()?1f:0.35f);
        syncPlayGlyph();setControlsVisible(true);syncKeepScreenOn();
        list.setAdapter(new ArrayAdapter<>(this,android.R.layout.simple_list_item_1,episodeLabels()));
    }
    private String[] episodeLabels(){String[] labels=new String[episodes.length()];for(int i=0;i<labels.length;i++)labels[i]=(i==index?"▶ ":"")+episodes.optJSONObject(i).optString("epLabel");return labels;}
    private void select(int selected){if(selected<0||selected>=episodes.length()||selected==index)return;saveProgress();try{loadAt(selected);}catch(Exception e){if(engine!=null)engine.pause();syncPlayGlyph();syncKeepScreenOn();showError("离线文件不可用（"+(e.getMessage()!=null?e.getMessage():"未知原因")+"），请返回片库检查");}}
    /* 已下载集投屏：先暂停本机（声音必须只从电视出），退出投屏后从电视当前进度接着在手机上放。 */
    private void openCast(){
        JSONObject item=current();if(item==null||engine==null)return;
        engine.pause();saveProgress();syncPlayGlyph();syncKeepScreenOn();
        Intent cast=new Intent(this,PhoneCastActivity.class)
            .putExtra("mode","local")
            .putExtra("id",item.optString("id"))
            .putExtra("title",item.optString("title"))
            .putExtra("positionMs",Math.max(0,engine.position()));
        try{startActivityForResult(cast,7402);}catch(RuntimeException denied){showError("投屏打开失败，请稍后再试。");}
    }
    @Override protected void onActivityResult(int requestCode,int resultCode,Intent data){
        super.onActivityResult(requestCode,resultCode,data);
        if(requestCode!=7402||resultCode!=RESULT_OK||data==null||engine==null||released)return;
        long position=data.getLongExtra("positionMs",0);
        String id=data.getStringExtra("id");
        try{
            if(id!=null&&!id.isEmpty()&&current()!=null&&!id.equals(current().optString("id"))){
                for(int i=0;i<episodes.length();i++)if(id.equals(episodes.optJSONObject(i).optString("id"))){loadAt(i);break;}
            }
            if(position>0){completed=false;engine.seek(position);saveProgress();}
            engine.play();syncPlayGlyph();syncKeepScreenOn();setControlsVisible(true);
        }catch(Exception failure){showError("回到手机播放失败，请重新打开这一集。");}
    }
    private void chooseEpisode(){new AlertDialog.Builder(this).setTitle("选集（仅本地已完成）").setItems(episodeLabels(),(d,p)->select(p)).setNegativeButton("取消",null).show();}
    private void chooseSpeed(){String[] labels=new String[SPEEDS.length];for(int i=0;i<labels.length;i++)labels[i]=SPEEDS[i]+"x";new AlertDialog.Builder(this).setTitle("播放倍速").setItems(labels,(d,p)->{speed=SPEEDS[p];preferences().edit().putFloat("kj-speed",speed).apply();if(engine!=null)engine.speed(speed);speedButton.setText(labels[p]);}).setNegativeButton("取消",null).show();}
    private void applyMode(){int[] modes={AspectRatioFrameLayout.RESIZE_MODE_FIT,AspectRatioFrameLayout.RESIZE_MODE_FILL,AspectRatioFrameLayout.RESIZE_MODE_ZOOM};mode=Math.max(0,Math.min(2,mode));video.setResizeMode(modes[mode]);modeButton.setText(new String[]{"默认","拉伸","平铺"}[mode]);}
    private void updateProgress(){if(engine==null)return;long duration=engine.duration(),position=engine.position();clock.setText(timeLabel(position,duration));syncPlayGlyph();if(!scrubbing)progress.setProgress(duration>0?(int)Math.min(1000,position*1000/duration):0);}
    private static String time(long ms){return timeComponent(ms,false);}
    static String timeLabel(long positionMs,long durationMs){if(durationMs<=0)return timeComponent(positionMs,false)+" / --:--";boolean hours=durationMs>=3600000L;return timeComponent(positionMs,hours)+" / "+timeComponent(durationMs,hours);}
    private static String timeComponent(long ms,boolean forceHours){if(ms<0)return "--:--";long s=ms/1000,h=s/3600,m=(s%3600)/60,sec=s%60;if(forceHours||h>0)return String.format(Locale.ROOT,"%d:%02d:%02d",h,m,sec);return String.format(Locale.ROOT,"%d:%02d",m,sec);}
    private void saveProgress(){JSONObject item=current();if(engine==null||item==null||released)return;preferences().edit().putLong(progressKey(item),completed?0:Math.max(0,engine.position())).apply();}
    void playbackEnded(){if(engine==null||released)return;completed=true;saveProgress();if(index+1<episodes.length())select(index+1);else{engine.pause();engine.seek(0);updateProgress();}syncKeepScreenOn();}
    private void showError(String message){error.setText(message);error.setVisibility(View.VISIBLE);if(controls!=null)controls.setVisibility(View.VISIBLE);handler.removeCallbacks(hideControls);}

    private void setFullscreen(boolean on,boolean explicit){if(!on)manualFullscreen=false;fullscreen=on;fullscreenButton.setText(on?"✕":"⛶");fullscreenButton.setContentDescription(on?"退出全屏":"全屏");list.setVisibility(on?View.GONE:View.VISIBLE);if(on)getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);if(explicit){rotationBlocked=!on;setRequestedOrientation(on?ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE:ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);}applyStageSize();setControlsVisible(true);}
    private void applyStageSize(){if(stage==null)return;root.removeView(stage);root.addView(stage,0,new LinearLayout.LayoutParams(-1,fullscreen?0:Math.round(getResources().getDisplayMetrics().widthPixels*9f/16f),fullscreen?1:0));}
    @Override public void onConfigurationChanged(Configuration config){super.onConfigurationChanged(config);if(!rotationBlocked&&!manualFullscreen)setFullscreen(config.orientation==Configuration.ORIENTATION_LANDSCAPE,false);applyStageSize();}
    @Override public void onBackPressed(){if(fullscreen){setFullscreen(false,true);return;}saveProgress();finish();}
    @Override protected void onStart(){super.onStart();released=false;if(orientationListener!=null&&orientationListener.canDetectOrientation())orientationListener.enable();if(engine!=null)handler.post(ticker);syncKeepScreenOn();}
    @Override protected void onStop(){if(orientationListener!=null)orientationListener.disable();handler.removeCallbacks(ticker);saveProgress();if(engine!=null&&PhoneCastDisplay.shouldPauseOnStop(engine.playing(),PhoneCastDisplay.hasMirroringOrExternalDisplay(this)))engine.pause();syncKeepScreenOn();super.onStop();}
    @Override protected void onSaveInstanceState(Bundle state){saveProgress();JSONObject item=current();if(item!=null)state.putString("id",item.optString("id"));state.putBoolean("fullscreen",fullscreen);state.putBoolean("rotationBlocked",rotationBlocked);state.putBoolean("manualFullscreen",manualFullscreen);state.putBoolean("playing",engine!=null&&engine.playing());state.putInt("mode",mode);super.onSaveInstanceState(state);}
    @Override protected void onDestroy(){handler.removeCallbacks(ticker);handler.removeCallbacks(hideControls);unregisterCastDisplayListener();releaseCastWakeLock();getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);saveProgress();released=true;if(engine!=null)engine.release();video.setPlayer(null);super.onDestroy();}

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
        public void play(){player.play();}public void pause(){player.pause();}public void seek(long p){pendingResume=0;player.seekTo(p);}public void speed(float s){player.setPlaybackSpeed(s);}public long position(){return pendingResume>0?pendingResume:player.getCurrentPosition();}public long duration(){return player.getDuration();}public boolean playing(){return player.getPlayWhenReady();}public void release(){player.release();}
    }
}
