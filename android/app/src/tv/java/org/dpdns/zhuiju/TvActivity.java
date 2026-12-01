package org.dpdns.zhuiju;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Build;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.KeyEvent;
import android.window.OnBackInvokedDispatcher;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.HorizontalScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URLEncoder;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
public final class TvActivity extends Activity {
    private static final int BACKGROUND = Color.rgb(8, 16, 21);
    private static final int SURFACE = Color.rgb(27, 43, 48);
    private static final int ACCENT = Color.rgb(76, 219, 181);
    private final ExecutorService requests = Executors.newFixedThreadPool(3);
    private final ExecutorService saves = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private String token = "";
    private JSONObject show;
    private JSONObject episode;
    private ExoPlayer player;
    private PlayerView playerView;
    private float playbackSpeed = 1f;
    private Button speedButton;
    private long requestGeneration;
    private long resumePosition;
    private LinearLayout root;
    private TvApiClient apiClient;
    private boolean foreground;
    private boolean destroyed;
    private boolean onHome;
    private boolean loadingPlayback;
    private TextView playbackStatus;
    private String selectedLine = "";
    private long loginAttempt;
    private volatile String progressError = "";

    private interface ResultHandler { void accept(JSONObject result); }

    private final Runnable progressTimer = new Runnable() {
        @Override public void run() {
            if (player != null) {
                saveProgress();
                main.postDelayed(this, 30000);
            }
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (apiClient == null) resetApiClient();
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hideSystemBars();
        token = getPreferences(MODE_PRIVATE).getString("token", "");
        playbackSpeed = PlaybackSpeeds.normalize(getPreferences(MODE_PRIVATE).getFloat("playbackSpeed", 1f));
        home();
    }

    private void resetApiClient() {
        String base = getPreferences(MODE_PRIVATE).getString("apiBase", TvApiClient.DEFAULT_BASE);
        try { apiClient = new TvApiClient(base, getPreferences(MODE_PRIVATE).getString("siteCookie", "")); }
        catch (IllegalArgumentException error) { apiClient = new TvApiClient(TvApiClient.DEFAULT_BASE, ""); }
    }

    private LinearLayout toolbar(LinearLayout parent) {
        HorizontalScrollView scroll = new HorizontalScrollView(this);
        scroll.setFillViewport(false);
        LinearLayout controls = row();
        scroll.addView(controls);
        parent.addView(scroll, new LinearLayout.LayoutParams(-1, -2));
        return controls;
    }

    private void networkDialog() {
        LinearLayout fields = new LinearLayout(this);
        fields.setOrientation(LinearLayout.VERTICAL);
        fields.setPadding(dp(24), 0, dp(24), 0);
        EditText address = new EditText(this);
        address.setSingleLine(true);
        address.setText(getPreferences(MODE_PRIVATE).getString("apiBase", TvApiClient.DEFAULT_BASE));
        address.setHint("HTTPS 服务地址");
        EditText password = new EditText(this);
        password.setHint("使用 zhuiju.dpdns.org 时填写网站访问密码");
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        fields.addView(text("可使用 https://zhuiju.dpdns.org，网站访问密码与账号密码不同。", 16));
        fields.addView(address);
        fields.addView(password);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("网络设置").setView(fields)
                .setPositiveButton("保存并检查", null).setNegativeButton("取消", null).create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String base;
            try { base = TvApiClient.normalizeBase(address.getText().toString()); }
            catch (IllegalArgumentException error) { address.setError(error.getMessage()); return; }
            if (!token.isEmpty() && !base.equals(TvApiClient.normalizeBase(getPreferences(MODE_PRIVATE).getString("apiBase", TvApiClient.DEFAULT_BASE)))) {
                password.setError("切换服务前请先退出当前账号");
                return;
            }
            String secret = password.getText().toString();
            String existingBase = getPreferences(MODE_PRIVATE).getString("apiBase", TvApiClient.DEFAULT_BASE);
            String cookie = base.equals(existingBase) ? getPreferences(MODE_PRIVATE).getString("siteCookie", "") : "";
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
            requests.execute(() -> {
                try {
                    TvApiClient candidate = new TvApiClient(base, cookie);
                    String nextCookie = secret.isEmpty() ? cookie : candidate.unlockSite(secret);
                    candidate = new TvApiClient(base, nextCookie);
                    JSONObject health = candidate.request("/api/health", "GET", null, "");
                    if (!health.optBoolean("ok")) throw new Exception("该地址未提供影视服务");
                    final TvApiClient ready = candidate;
                    final String savedCookie = nextCookie;
                    main.post(() -> {
                        if (destroyed) return;
                        getPreferences(MODE_PRIVATE).edit().putString("apiBase", base).putString("siteCookie", savedCookie).apply();
                        apiClient = ready;
                        dialog.dismiss();
                        home();
                        message("服务连接成功");
                    });
                } catch (Exception error) {
                    main.post(() -> { if (!destroyed) { dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true); password.setError(error.getMessage()); } });
                }
            });
        }));
        dialog.show();
    }

    private void hideSystemBars() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private GradientDrawable surface(int color) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(dp(8));
        return background;
    }

    private TextView text(String value, int size) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextColor(Color.WHITE);
        view.setTextSize(size);
        return view;
    }

    private Button button(String label, Runnable action) {
        Button view = new Button(this);
        view.setText(label);
        view.setTextColor(Color.WHITE);
        view.setAllCaps(false);
        view.setBackground(surface(SURFACE));
        view.setPadding(dp(15), dp(8), dp(15), dp(8));
        view.setOnFocusChangeListener((item, focused) -> {
            item.setBackground(surface(focused ? ACCENT : SURFACE));
            ((Button) item).setTextColor(focused ? BACKGROUND : Color.WHITE);
        });
        view.setOnClickListener(item -> action.run());
        return view;
    }

    private void addButton(LinearLayout row, String label, Runnable action) {
        Button item = button(label, action);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-2, dp(48));
        params.setMargins(0, 0, dp(10), dp(10));
        row.addView(item, params);
    }

    private LinearLayout row() {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        return row;
    }

    private LinearLayout page(String title) {
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(40), dp(24), dp(40), dp(24));
        root.setBackgroundColor(BACKGROUND);
        TextView heading = text(title, 28);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        root.addView(heading);
        setContentView(root);
        return root;
    }

    private LinearLayout scrollContent(LinearLayout parent) {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(false);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(content);
        parent.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        return content;
    }

    private String encode(String value) {
        try { return URLEncoder.encode(value, "UTF-8"); }
        catch (java.io.UnsupportedEncodingException error) { throw new IllegalStateException(error); }
    }

    private void load(String path, ResultHandler success) {
        load(path, success, null);
    }

    private void load(String path, ResultHandler success, TextView status) {
        long generation = requestGeneration;
        String requestToken = token;
        TvApiClient requestClient = apiClient;
        requests.execute(() -> {
            try {
                JSONObject result = requestClient.request(path, "GET", null, requestToken);
                main.post(() -> {
                    if (generation != requestGeneration || isFinishing() || destroyed) return;
                    try { success.accept(result); }
                    catch (RuntimeException error) {
                        if (path.startsWith("/api/play?")) releasePlayer();
                        if (status != null) status.setText("当前设备未能初始化播放或页面，请重试或切换线路。");
                        message("当前设备未能完成该操作，请重试");
                    }
                });
            } catch (Exception error) {
                main.post(() -> {
                    if (generation != requestGeneration || isFinishing() || destroyed) return;
                    if (status != null) status.setText("请求失败：" + error.getMessage() + "\n可重新加载，或打开网络设置检查连接。");
                    if (error instanceof TvApiClient.ApiException) {
                        TvApiClient.ApiException apiError = (TvApiClient.ApiException) error;
                        if (apiError.status == 401 && !apiError.siteAccessRequired && requestToken.equals(token)) {
                            token = "";
                            getPreferences(MODE_PRIVATE).edit().remove("token").apply();
                            if (status != null) status.setText("账号登录已过期，请重新登录");
                        }
                    }
                    message(error.getMessage());
                });
            }
        });
    }

    private void message(String value) { Toast.makeText(this, value == null ? "网络请求失败" : value, Toast.LENGTH_LONG).show(); }

    private void home() {
        releasePlayer();
        requestGeneration++;
        show = null;
        onHome = true;
        LinearLayout content = page("追剧AI  ·  电视版");
        LinearLayout controls = toolbar(content);
        addButton(controls, "搜索", this::searchDialog);
        addButton(controls, "热门", () -> list("热门影视", "/api/list?sort=heat&limit=60"));
        addButton(controls, "电视剧", () -> list("电视剧", "/api/list?cat=tv&sort=heat&limit=60"));
        addButton(controls, "电影", () -> list("电影", "/api/list?cat=movie&sort=heat&limit=60"));
        addButton(controls, "动漫", () -> list("动漫", "/api/list?cat=anime&sort=heat&limit=60"));
        addButton(controls, "综艺", () -> list("综艺", "/api/list?cat=variety&sort=heat&limit=60"));
        addButton(controls, token.isEmpty() ? "账号登录" : "观看记录", token.isEmpty() ? this::loginDialog : this::history);
        if (!token.isEmpty()) addButton(controls, "退出账号", this::logout);
        addButton(controls, "网络设置", this::networkDialog);
        addButton(controls, "重新加载", this::home);
        LinearLayout items = scrollContent(content);
        TextView title = text("热门影视", 20);
        items.addView(title);
        TextView status = text("正在加载…", 16);
        items.addView(status);
        load("/api/list?sort=heat&limit=48", data -> { items.removeView(status); appendShows(items, data.optJSONArray("items")); }, status);
    }

    private void list(String title, String path) {
        releasePlayer();
        requestGeneration++;
        onHome = false;
        LinearLayout content = page(title);
        addButton(content, "返回首页", this::home);
        LinearLayout items = scrollContent(content);
        TextView status = text("正在加载…", 16);
        items.addView(status);
        load(path, data -> { items.removeView(status); appendShows(items, data.optJSONArray("items")); }, status);
    }

    private void appendShows(LinearLayout parent, JSONArray items) {
        if (items == null || items.length() == 0) { parent.addView(text("暂无内容", 18)); return; }
        LinearLayout current = null;
        for (int index = 0; index < items.length(); index++) {
            JSONObject item = items.optJSONObject(index);
            if (item == null) continue;
            if (current == null || current.getChildCount() == 4) { current = row(); parent.addView(current); }
            String id = item.optString("id", item.optString("showId"));
            Button card = button(item.optString("title", "未命名") + "\n" + item.optString("remarks", ""), () -> openShow(id));
            card.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, dp(84), 1);
            params.setMargins(0, dp(8), dp(10), 0);
            current.addView(card, params);
        }
    }

    private void searchDialog() {
        EditText query = new EditText(this);
        query.setSingleLine(true);
        query.setHint("输入影片名称");
        new AlertDialog.Builder(this).setTitle("搜索影视").setView(query)
                .setNegativeButton("取消", null)
                .setPositiveButton("搜索", (dialog, which) -> {
                    String value = query.getText().toString().trim();
                    if (!value.isEmpty()) list("搜索：" + value, "/api/list?limit=60&q=" + encode(value));
                }).show();
    }

    private void loginDialog() {
        LinearLayout fields = new LinearLayout(this);
        fields.setOrientation(LinearLayout.VERTICAL);
        fields.setPadding(dp(24), 0, dp(24), 0);
        EditText username = new EditText(this);
        username.setHint("账号");
        EditText password = new EditText(this);
        password.setHint("密码");
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        fields.addView(username);
        fields.addView(password);
        new AlertDialog.Builder(this).setTitle("账号密码登录").setView(fields)
                .setNegativeButton("取消", null)
                .setPositiveButton("登录", (dialog, which) -> {
                    String user = username.getText().toString().trim();
                    String secret = password.getText().toString();
                    if (user.isEmpty() || secret.isEmpty()) { message("请输入账号和密码"); return; }
                    long attempt = ++loginAttempt;
                    TvApiClient loginClient = apiClient;
                    requests.execute(() -> {
                        try {
                            JSONObject body = new JSONObject().put("username", user).put("password", secret);
                            JSONObject result = loginClient.request("/api/auth/login", "POST", body, "");
                            String nextToken = result.getString("token");
                            main.post(() -> {
                                if (destroyed || attempt != loginAttempt || loginClient != apiClient) {
                                    if (!requests.isShutdown()) requests.execute(() -> { try { loginClient.request("/api/auth/logout", "POST", null, nextToken); } catch (Exception ignored) { } });
                                    return;
                                }
                                token = nextToken;
                                getPreferences(MODE_PRIVATE).edit().putString("token", token).apply();
                                message("登录成功");
                                home();
                            });
                        } catch (Exception error) { main.post(() -> { if (!destroyed && attempt == loginAttempt) message(error.getMessage()); }); }
                    });
                }).show();
    }

    private void logout() {
        loginAttempt++;
        String previous = token;
        TvApiClient previousClient = apiClient;
        token = "";
        getPreferences(MODE_PRIVATE).edit().remove("token").apply();
        requests.execute(() -> { try { previousClient.request("/api/auth/logout", "POST", null, previous); } catch (Exception ignored) { } });
        home();
    }

    private void history() {
        releasePlayer();
        requestGeneration++;
        onHome = false;
        LinearLayout content = page("观看记录");
        addButton(content, "返回首页", this::home);
        LinearLayout items = scrollContent(content);
        TextView status = text("正在加载观看记录…", 16);
        items.addView(status);
        addButton(content, "账号登录", this::loginDialog);
        load("/api/user/progress?limit=100", data -> { items.removeView(status); appendShows(items, data.optJSONArray("items")); }, status);
    }

    private void openShow(String id) {
        releasePlayer();
        requestGeneration++;
        onHome = false;
        LinearLayout content = page("正在加载影视详情…");
        addButton(content, "返回首页", this::home);
        load("/api/show?id=" + encode(id), data -> {
            show = data;
            showDetails();
        });
    }

    private void showDetails() {
        releasePlayer();
        if (show == null) { home(); return; }
        requestGeneration++;
        onHome = false;
        LinearLayout content = page(show.optString("title", "影视详情"));
        addButton(content, "返回首页", this::home);
        LinearLayout items = scrollContent(content);
        TextView synopsis = text(show.optString("synopsis", ""), 16);
        synopsis.setPadding(0, dp(12), 0, dp(12));
        items.addView(synopsis);
        if (!token.isEmpty()) {
            load("/api/user/progress?limit=1&show=" + encode(show.optString("id")), data -> {
                JSONArray history = data.optJSONArray("items");
                if (history == null || history.length() == 0) return;
                JSONObject progress = history.optJSONObject(0);
                if (progress == null) return;
                JSONObject savedEpisode = episodeByIndex(progress.optInt("idx", -1));
                if (savedEpisode != null) {
                    Button resume = button("继续观看 · " + savedEpisode.optString("label"), () -> startEpisode(savedEpisode, "", (long) (progress.optDouble("position", 0) * 1000)));
                    items.addView(resume, 0);
                }
            });
        }
        items.addView(text("选择剧集", 20));
        JSONArray episodes = show.optJSONArray("episodes");
        if (episodes == null || episodes.length() == 0) { items.addView(text("暂无剧集", 18)); return; }
        LinearLayout current = null;
        for (int index = 0; index < episodes.length(); index++) {
            JSONObject item = episodes.optJSONObject(index);
            if (item == null) continue;
            if (current == null || current.getChildCount() == 4) { current = row(); items.addView(current); }
            Button episodeButton = button(item.optString("label", "第" + (index + 1) + "集"), () -> startEpisode(item, "", 0));
            episodeButton.setMaxLines(2);
            LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(0, dp(64), 1);
            size.setMargins(0, dp(6), dp(8), 0);
            current.addView(episodeButton, size);
        }
    }

    private JSONObject episodeByIndex(int idx) {
        if (show == null) return null;
        JSONArray episodes = show.optJSONArray("episodes");
        if (episodes == null) return null;
        for (int index = 0; index < episodes.length(); index++) {
            JSONObject item = episodes.optJSONObject(index);
            if (item != null && item.optInt("idx", -1) == idx) return item;
        }
        return null;
    }

    private void startEpisode(JSONObject selected, String line, long position) {
        if (show == null || selected == null || selected.optInt("idx", -1) < 0) { message("剧集信息无效，请返回选集"); return; }
        releasePlayer();
        episode = selected;
        resumePosition = position;
        requestGeneration++;
        onHome = false;
        selectedLine = line;
        loadingPlayback = true;
        LinearLayout content = page(show.optString("title") + " · " + episode.optString("label"));
        addButton(content, "返回选集", this::showDetails);
        LinearLayout recovery = toolbar(content);
        addButton(recovery, "重试本集", () -> startEpisode(episode, selectedLine, player == null ? resumePosition : player.getCurrentPosition()));
        addButton(recovery, "切换线路", this::loadLines);
        addButton(recovery, "网络设置", this::networkDialog);
        TextView loading = text("正在检查剧集与片源…", 18);
        content.addView(loading);
        playbackStatus = loading;
        int idx = episode.optInt("idx", -1);
        String id = show.optString("id");
        if (idx < 0) { loading.setText("剧集信息无效"); return; }
        String path = "/api/play?show=" + encode(id) + "&ep=" + idx + (line.isEmpty() ? "" : "&line=" + encode(line));
        load(path, result -> {
            loadingPlayback = false;
            try { TvPlaybackValidation.validate(result, id, selected); }
            catch (Exception error) { loading.setText(error.getMessage()); return; }
            String url = result.optString("url");
            if (!url.startsWith("https://")) { loading.setText("片源地址无效或不安全"); return; }
            selectedLine = result.optString("provider", line);
            loading.setText("正在缓冲 · " + result.optString("line", "自动"));
            androidx.media3.datasource.DefaultHttpDataSource.Factory http = new androidx.media3.datasource.DefaultHttpDataSource.Factory()
                    .setConnectTimeoutMs(15000).setReadTimeoutMs(25000).setAllowCrossProtocolRedirects(false)
                    .setUserAgent("ZhuijuTV/0.1.2");
            androidx.media3.exoplayer.DefaultRenderersFactory renderers = new androidx.media3.exoplayer.DefaultRenderersFactory(this).setEnableDecoderFallback(true);
            player = new ExoPlayer.Builder(this, renderers)
                    .setMediaSourceFactory(new androidx.media3.exoplayer.source.DefaultMediaSourceFactory(this).setDataSourceFactory(http)).build();
            playerView = new PlayerView(this);
            playerView.setPlayer(player);
            content.addView(playerView, new LinearLayout.LayoutParams(-1, 0, 1));
            LinearLayout controls = toolbar(content);
            addButton(controls, "线路：" + result.optString("line", "自动"), () -> chooseLine(result.optJSONArray("options")));
            addButton(controls, "选集", this::showDetails);
            addButton(controls, "下一集", this::nextEpisode);
            speedButton = button("倍速 " + playbackSpeed + "×", this::chooseSpeed);
            controls.addView(speedButton, new LinearLayout.LayoutParams(-2, dp(48)));
            MediaItem.Builder media = new MediaItem.Builder().setUri(url);
            if ("hls".equalsIgnoreCase(result.optString("kind")) || url.contains(".m3u8")) media.setMimeType(MimeTypes.APPLICATION_M3U8);
            player.setMediaItem(media.build());
            player.setPlaybackSpeed(playbackSpeed);
            player.addListener(new Player.Listener() {
                @Override public void onPlayerError(androidx.media3.common.PlaybackException error) {
                    showPlaybackFailure(error.getErrorCodeName());
                }
                @Override public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_READY) loading.setText("正在播放 · " + result.optString("line", "自动"));
                    else if (state == Player.STATE_BUFFERING) loading.setText("正在缓冲…");
                }
            });
            player.prepare();
            if (resumePosition > 0) player.seekTo(resumePosition);
            player.setPlayWhenReady(foreground);
            playerView.requestFocus();
            main.postDelayed(progressTimer, 30000);
        }, loading);
    }

    private void loadLines() {
        if (show == null || episode == null) return;
        load("/api/lines?show=" + encode(show.optString("id")) + "&ep=" + episode.optInt("idx"), data -> chooseLine(data.optJSONArray("options")), playbackStatus);
    }

    private void showPlaybackFailure(String code) {
        if (playbackStatus != null) playbackStatus.setText("该线路播放失败（" + code + "），可重试本集或切换线路。不会自动跳到其它集。");
    }

    private void chooseLine(JSONArray lines) {
        if (lines == null || lines.length() == 0) { message("暂无可切换线路"); return; }
        String[] labels = new String[lines.length()];
        for (int index = 0; index < lines.length(); index++) {
            JSONObject line = lines.optJSONObject(index);
            labels[index] = line == null ? "不可用" : line.optString("label", "线路") + ("dup".equals(line.optString("status")) ? "（串集，停用）" : "");
        }
        new AlertDialog.Builder(this).setTitle("选择播放线路").setItems(labels, (dialog, which) -> {
            JSONObject line = lines.optJSONObject(which);
            if (line == null || line.optString("provider").isEmpty() || "dup".equals(line.optString("status")) || "dead".equals(line.optString("status"))) { message("该线路不可用"); return; }
            long position = player == null ? resumePosition : player.getCurrentPosition();
            startEpisode(episode, line.optString("provider"), position);
        }).setNegativeButton("取消", null).show();
    }

    private void chooseSpeed() {
        new AlertDialog.Builder(this).setTitle("播放速度")
                .setSingleChoiceItems(PlaybackSpeeds.labels(), PlaybackSpeeds.indexOf(playbackSpeed), (dialog, which) -> {
                    playbackSpeed = PlaybackSpeeds.values()[which];
                    getPreferences(MODE_PRIVATE).edit().putFloat("playbackSpeed", playbackSpeed).apply();
                    if (player != null) player.setPlaybackSpeed(playbackSpeed);
                    if (speedButton != null) speedButton.setText("倍速 " + playbackSpeed + "×");
                    dialog.dismiss();
                }).setNegativeButton("取消", null).show();
    }

    private void nextEpisode() {
        JSONArray episodes = show.optJSONArray("episodes");
        if (episodes == null) return;
        for (int index = 0; index < episodes.length() - 1; index++) {
            JSONObject item = episodes.optJSONObject(index);
            if (item != null && item.optInt("idx", -1) == episode.optInt("idx", -2)) {
                JSONObject next = episodes.optJSONObject(index + 1);
                if (next != null) startEpisode(next, "", 0);
                return;
            }
        }
        message("已经是最后一集");
    }

    private void saveProgress() {
        if (token.isEmpty() || player == null || show == null || episode == null) return;
        final String saveToken = token;
        final TvApiClient saveClient = apiClient;
        final String showId = show.optString("id");
        final int idx = episode.optInt("idx", -1);
        final long position = Math.max(0, player.getCurrentPosition() / 1000);
        final long duration = player.getDuration() / 1000;
        if (player.getPlaybackState() != Player.STATE_READY && position == 0) return;
        if (showId.isEmpty() || idx < 0 || position > 86400) return;
        saves.execute(() -> {
            try {
                JSONObject body = new JSONObject().put("showId", showId).put("idx", idx).put("position", position);
                if (duration > 0 && duration <= 86400) body.put("duration", duration);
                saveClient.request("/api/user/progress", "PUT", body, saveToken);
            } catch (Exception error) { progressError = "观看进度同步失败，请检查网络或重新登录"; }
        });
    }

    private void releasePlayer() {
        loadingPlayback = false;
        main.removeCallbacks(progressTimer);
        if (player != null) {
            saveProgress();
            if (playerView != null) playerView.setPlayer(null);
            player.release();
            player = null;
            playerView = null;
            speedButton = null;
        }
    }

    @Override protected void onPause() {
        foreground = false;
        saveProgress();
        if (player != null) player.pause();
        super.onPause();
    }

    @Override public void onBackPressed() {
        handleBack();
    }

    private void handleBack() {
        if (player != null || loadingPlayback) { requestGeneration++; releasePlayer(); showDetails(); }
        else if (onHome) finish();
        else home();
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        if (!progressError.isEmpty()) { message(progressError); progressError = ""; }
    }

    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        if (player != null && event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0
                && event.getKeyCode() == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE) {
            if (player.isPlaying()) player.pause(); else player.play();
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override protected void onDestroy() {
        destroyed = true;
        foreground = false;
        loginAttempt++;
        requestGeneration++;
        releasePlayer();
        requests.shutdown();
        saves.shutdown();
        super.onDestroy();
    }
}
