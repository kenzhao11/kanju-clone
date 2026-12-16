package org.dpdns.zhuiju;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.WindowManager;
import android.view.View;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.SeekBar;
import android.widget.TextView;
import java.io.File;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * DLNA 投屏：搜同一 Wi-Fi 上的 MediaRenderer，选中后把当前集发过去播放，
 * 本页即遥控器（播放/暂停、拖进度、音量、上下集/选集、退出）。
 * 在线片源经本机代理转发（电视直连多数要签名/Referer 连不上），已下载集由本机 HTTP 服务流出。
 * 投屏期间手机本地播放器由调用方暂停；退出后调用方从结果里的进度接着放。
 */
public final class PhoneCastActivity extends Activity {
    static final int RESULT_POSITION = 4123;
    private static final int PERMISSION_NEARBY = 4124;

    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private WifiManager.MulticastLock multicastLock;

    private TextView statusView;
    private TextView episodeTitle;
    private TextView clockView;
    private ListView deviceList;
    private LinearLayout remoteControls;
    private Button playPauseButton;
    private Button previousButton;
    private Button nextButton;
    private SeekBar progressBar;
    private SeekBar volumeBar;
    private Button retrySearchButton;

    private DlnaDevice.Info device;
    private CastHttpServer server;
    private String localHistory = "";
    private List<DlnaDevice.Info> devices = new ArrayList<>();

    // 当前集（本地走 PhoneOfflinePlaylist 的行，在线走 showId/epKey + 解析出的真实地址）
    private boolean onlineMode;
    private JSONArray localEpisodes = new JSONArray();
    private int episodeIndex = -1;
    private String showId = "";
    private String title = "";
    private String line = "";
    private String currentEpKey = "";
    private String currentEpLabel = "";
    private String currentUrl = "";
    private String currentKind = "";
    private long startPositionMs;
    private String[] remoteEpKeys = new String[0];
    private String[] remoteEpLabels = new String[0];

    private long durationMs = -1;
    private long positionMs;
    private boolean tvPlaying;
    private boolean connected;
    private boolean scrubbing;
    private boolean finishingCast;
    private boolean batteryBypassed;
    private boolean waitingForBatterySettings;
    private boolean castFlowStarted;
    private int pollFailures;
    private final Runnable poller = new Runnable() {
        @Override public void run() {
            if (connected && !finishingCast && !isFinishing()) {
                pollOnce();
                handler.postDelayed(this, 1000);
            }
        }
    };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        // 投屏页开着就保持屏幕常亮（含搜索设备阶段）；锁屏断流的根子在服务器托管，已移到前台服务，
        // 页面常亮只是让遥控状态看得见、别在搜设备时先熄屏。暂停不停常亮，退出页面随窗口结束自动去掉。
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        buildLayout();
        parseIntent();
        if (episodeIndex < 0 && !onlineMode) {
            setStatus("这一集的下载记录不在了，退回去从「我的下载」里重新打开再投屏。");
            return;
        }
        episodeTitle.setText(titleText());
        checkBatteryBeforeCast();
    }

    @Override protected void onResume() {
        super.onResume();
        if (waitingForBatterySettings) {
            waitingForBatterySettings = false;
            checkBatteryBeforeCast();
        }
    }

    /** 开始投屏前检查电池限制：任一不满足弹中文提示，可去设置或选择仍然投屏。 */
    private void checkBatteryBeforeCast() {
        if (batteryBypassed || !PhoneCastBatteryGuard.needsPrompt(this)) {
            startCastFlow();
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("投屏保活提示")
                .setMessage(PhoneCastBatteryGuard.MESSAGE)
                .setPositiveButton(PhoneCastBatteryGuard.SETTINGS_BUTTON, (dialog, which) -> {
                    waitingForBatterySettings = PhoneCastBatteryGuard.openSettings(this);
                    if (!waitingForBatterySettings) {
                        batteryBypassed = true;
                        startCastFlow();
                    }
                })
                .setNegativeButton(PhoneCastBatteryGuard.CONTINUE_BUTTON, (dialog, which) -> {
                    batteryBypassed = true;
                    startCastFlow();
                })
                .setOnCancelListener(dialog -> {
                    batteryBypassed = true;
                    startCastFlow();
                })
                .show();
    }

    private void startCastFlow() {
        if (castFlowStarted || finishingCast || isFinishing()) return;
        castFlowStarted = true;
        maybeAskNearbyPermission();
    }

    private void parseIntent() {
        Intent intent = getIntent();
        onlineMode = "online".equals(intent.getStringExtra("mode"));
        title = intent.getStringExtra("title") == null ? "" : intent.getStringExtra("title");
        startPositionMs = intent.getLongExtra("positionMs", 0);
        positionMs = startPositionMs;
        if (onlineMode) {
            showId = value(intent.getStringExtra("showId"));
            line = value(intent.getStringExtra("line"));
            currentEpKey = value(intent.getStringExtra("epKey"));
            currentEpLabel = value(intent.getStringExtra("epLabel"));
            currentUrl = value(intent.getStringExtra("url"));
            currentKind = value(intent.getStringExtra("kind"));
            String episodesJson = intent.getStringExtra("episodes");
            if (episodesJson != null && !episodesJson.isEmpty()) {
                try {
                    JSONArray rows = new JSONArray(episodesJson);
                    remoteEpKeys = new String[rows.length()];
                    remoteEpLabels = new String[rows.length()];
                    for (int i = 0; i < rows.length(); i++) {
                        JSONObject row = rows.getJSONObject(i);
                        remoteEpKeys[i] = row.optString("epKey");
                        remoteEpLabels[i] = row.optString("epLabel", "第" + remoteEpKeys[i] + "集");
                        if (remoteEpKeys[i].equals(currentEpKey)) episodeIndex = i;
                    }
                } catch (Exception ignored) { }
            }
            if (episodeIndex < 0) {
                remoteEpKeys = new String[]{currentEpKey};
                remoteEpLabels = new String[]{currentEpLabel.isEmpty() ? "当前集" : currentEpLabel};
                episodeIndex = 0;
            }
        } else {
            String wanted = intent.getStringExtra("id");
            try (PhoneDownloadQueue queue = new PhoneDownloadQueue(this, false)) {
                JSONArray rows = queue.snapshot();
                String show = null;
                for (int i = 0; i < rows.length(); i++) {
                    if (rows.getJSONObject(i).optString("id").equals(wanted)) {
                        show = rows.getJSONObject(i).optString("showId");
                    }
                }
                if (show != null) {
                    localEpisodes = PhoneOfflinePlaylist.load(this, rows, show);
                    for (int i = 0; i < localEpisodes.length(); i++) {
                        if (wanted.equals(localEpisodes.getJSONObject(i).optString("id"))) episodeIndex = i;
                    }
                }
            } catch (Exception failure) {
                episodeIndex = -1;
            }
            if (episodeIndex >= 0) {
                JSONObject item = localEpisodes.optJSONObject(episodeIndex);
                if (item != null) {
                    if (title.isEmpty()) title = item.optString("title");
                    currentEpLabel = item.optString("epLabel");
                    currentEpKey = item.optString("epKey");
                }
            }
        }
    }

    private static String value(String s) {
        return s == null ? "" : s;
    }

    private String titleText() {
        String label = currentEpLabel == null || currentEpLabel.isEmpty() ? "当前集" : currentEpLabel;
        return title == null || title.isEmpty() ? label : title + " · " + label;
    }

    private int episodeCount() {
        return onlineMode ? remoteEpKeys.length : localEpisodes.length();
    }

    // ---------- 布局 ----------

    private TextView text(String value, float size) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(0xFFFFFFFF);
        view.setPadding(dp(16), dp(10), dp(16), dp(10));
        return view;
    }

    private Button button(String label, String tag, View.OnClickListener click) {
        Button view = new Button(this);
        view.setText(label);
        view.setTag(tag);
        view.setOnClickListener(click);
        return view;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void buildLayout() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(android.graphics.Color.BLACK);

        TextView heading = text("投屏到电视", 20);
        heading.setTag("cast-heading");
        root.addView(heading);

        episodeTitle = text("", 14);
        episodeTitle.setTag("cast-title");
        root.addView(episodeTitle);

        statusView = text("正在搜索同一 Wi-Fi 上的电视…", 14);
        statusView.setTag("cast-status");
        root.addView(statusView);

        deviceList = new ListView(this);
        deviceList.setTag("cast-device-list");
        deviceList.setBackgroundColor(android.graphics.Color.BLACK);
        deviceList.setOnItemClickListener((AdapterView<?> parent, View view, int position, long id) -> {
            DlnaDevice.Info chosen = devices.get(position);
            connectTo(chosen);
        });
        root.addView(deviceList, new LinearLayout.LayoutParams(-1, 0, 1));

        retrySearchButton = button("重新搜索", "cast-retry", v -> startDiscovery());
        root.addView(retrySearchButton);

        remoteControls = new LinearLayout(this);
        remoteControls.setOrientation(LinearLayout.VERTICAL);
        remoteControls.setTag("cast-remote");
        remoteControls.setVisibility(View.GONE);

        LinearLayout mainRow = new LinearLayout(this);
        mainRow.setOrientation(LinearLayout.HORIZONTAL);
        mainRow.setGravity(Gravity.CENTER_VERTICAL);
        playPauseButton = button("▶", "cast-playpause", v -> togglePlayPause());
        playPauseButton.setContentDescription("播放/暂停");
        mainRow.addView(playPauseButton, new LinearLayout.LayoutParams(-2, -2));
        progressBar = new SeekBar(this);
        progressBar.setTag("cast-progress");
        progressBar.setMax(1000);
        progressBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onStartTrackingTouch(SeekBar bar) { scrubbing = true; }
            @Override public void onStopTrackingTouch(SeekBar bar) {
                scrubbing = false;
                if (durationMs > 0) {
                    long target = durationMs * bar.getProgress() / 1000;
                    soapCall("Seek", DlnaSoap.seek(target), DlnaSoap.AV_TRANSPORT, null);
                }
            }
            @Override public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) { }
        });
        mainRow.addView(progressBar, new LinearLayout.LayoutParams(0, -2, 1));
        clockView = text("0:00 / --:--", 12);
        clockView.setTag("cast-clock");
        mainRow.addView(clockView);
        remoteControls.addView(mainRow);

        TextView volumeLabel = text("音量", 12);
        remoteControls.addView(volumeLabel);
        volumeBar = new SeekBar(this);
        volumeBar.setTag("cast-volume");
        volumeBar.setMax(100);
        volumeBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onStartTrackingTouch(SeekBar bar) { }
            @Override public void onStopTrackingTouch(SeekBar bar) {
                if (device != null && device.renderingControlControlUrl != null
                        && !device.renderingControlControlUrl.isEmpty()) {
                    soapCall("SetVolume", DlnaSoap.setVolume(bar.getProgress()),
                            device.renderingControlServiceType.isEmpty()
                                    ? DlnaSoap.RENDERING_CONTROL : device.renderingControlServiceType, null);
                }
            }
            @Override public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) { }
        });
        remoteControls.addView(volumeBar);

        LinearLayout epRow = new LinearLayout(this);
        epRow.setOrientation(LinearLayout.HORIZONTAL);
        previousButton = button("上一集", "cast-prev", v -> switchEpisode(episodeIndex - 1));
        epRow.addView(previousButton, new LinearLayout.LayoutParams(0, -2, 1));
        nextButton = button("下一集", "cast-next", v -> switchEpisode(episodeIndex + 1));
        epRow.addView(nextButton, new LinearLayout.LayoutParams(0, -2, 1));
        epRow.addView(button("选集", "cast-episodes", v -> chooseEpisode()),
                new LinearLayout.LayoutParams(0, -2, 1));
        remoteControls.addView(epRow);

        remoteControls.addView(button("退出投屏", "cast-exit", v -> exitCast()));
        root.addView(remoteControls);
        setContentView(root);
    }

    // ---------- 权限（Android 13+ 附近设备）：说明用途后请求；被拒也继续搜，搜不到时文案会说明 ----------

    private void maybeAskNearbyPermission() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(android.Manifest.permission.NEARBY_WIFI_DEVICES)
                        != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            new AlertDialog.Builder(this)
                    .setTitle("投屏需要查找电视")
                    .setMessage("投屏要搜索同一个 Wi-Fi 上的电视。Android 13 以上需要允许“附近设备”权限才能搜索局域网设备；我们不会读取你的位置，也不会把设备列表发给别人。")
                    .setPositiveButton("允许并搜索", (d, w) ->
                            requestPermissions(new String[]{android.Manifest.permission.NEARBY_WIFI_DEVICES}, PERMISSION_NEARBY))
                    .setNegativeButton("直接搜索", (d, w) -> startDiscovery())
                    .setCancelable(false)
                    .show();
            return;
        }
        startDiscovery();
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == PERMISSION_NEARBY) startDiscovery();
    }

    // ---------- 搜索设备 ----------

    private void acquireMulticastLock() {
        try {
            WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
            if (wifi != null) {
                multicastLock = wifi.createMulticastLock("zhuiju-cast-ssdp");
                multicastLock.setReferenceCounted(false);
                multicastLock.acquire();
            }
        } catch (RuntimeException ignored) { }
    }

    private void releaseMulticastLock() {
        try {
            if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
        } catch (RuntimeException ignored) { }
        multicastLock = null;
    }

    private void startDiscovery() {
        if (finishingCast || isFinishing()) return;
        connected = false;
        remoteControls.setVisibility(View.GONE);
        deviceList.setVisibility(View.VISIBLE);
        retrySearchButton.setVisibility(View.GONE);
        setStatus("正在搜索同一 Wi-Fi 上的电视…");
        acquireMulticastLock();
        work.execute(() -> {
            List<DlnaDevice.Info> found;
            try {
                found = DlnaClient.discover(5000);
            } catch (Exception e) {
                found = new ArrayList<>();
            }
            List<DlnaDevice.Info> result = found;
            runOnUiThread(() -> {
                releaseMulticastLock();
                if (isFinishing() || finishingCast) return;
                devices = result;
                if (devices.isEmpty()) {
                    setStatus("没找到电视。请确认手机和电视连在同一个 Wi-Fi（不要用访客网络），电视已经开机；"
                            + "如果电视上装的是接收端 App，请先在电视上打开它。电脑需要安装接收端，例如 Macast，装好打开后再试。");
                    retrySearchButton.setVisibility(View.VISIBLE);
                    deviceList.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_list_item_1,
                            new String[]{"（附近没有可投屏的设备）"}));
                    return;
                }
                setStatus("找到这些设备，点一个开始投屏：");
                List<String> labels = new ArrayList<>();
                for (DlnaDevice.Info info : devices) {
                    String type = info.displayType();
                    labels.add(info.displayName() + (type.isEmpty() ? "" : "\n" + type));
                }
                deviceList.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_list_item_1, labels));
            });
        });
    }

    // ---------- 连接与切集 ----------

    private void connectTo(DlnaDevice.Info chosen) {
        device = chosen;
        setStatus("正在把这一集送到「" + chosen.displayName() + "」…");
        resolveAndStart(0);
    }

    /** 解析当前集地址 → 起本机服务 → SetAVTransportURI → Play。seekMs 为该集起始进度。 */
    private void resolveAndStart(long seekMs) {
        work.execute(() -> {
            CastHttpServer startedServer = null;
            try {
                CastHttpServer newServer = buildServerForCurrent();
                if (newServer == null) {
                    runOnUiThread(() -> setStatus("这一集没有能投屏的地址（文件不在了，或线路暂时取不到）。换一集或稍后再试。"));
                    return;
                }
                String lanIp = localLanIp();
                if (lanIp.isEmpty()) {
                    newServer.stop();
                    runOnUiThread(() -> setStatus("没找到手机在局域网里的地址。请确认手机连着 Wi-Fi 后再试。"));
                    return;
                }
                newServer.start();
                startedServer = newServer;
                String uri = newServer.playbackUrl(lanIp);
                String mime = CastHttpServer.mimeFor(currentKind.equals("hls") ? "index.m3u8" : uri);
                String metadata = DlnaSoap.videoMetadata(titleText(), mime, uri);
                DlnaClient.postSoap(device.avTransportControlUrl,
                        device.avTransportServiceType.isEmpty() ? DlnaSoap.AV_TRANSPORT : device.avTransportServiceType,
                        "SetAVTransportURI", DlnaSoap.setAvTransportUri(uri, metadata));
                if (seekMs > 0) {
                    DlnaClient.postSoap(device.avTransportControlUrl, avTransportType(), "Seek", DlnaSoap.seek(seekMs));
                }
                DlnaClient.postSoap(device.avTransportControlUrl, avTransportType(), "Play", DlnaSoap.play());
                // 旧服务在新地址接上后再停，避免电视在切换瞬间断流。
                CastHttpServer old = server;
                server = newServer;
                if (old != null) old.stop();
                // 服务器转交前台服务托管：锁屏/切后台/离开本页都不停流，只有停止投屏才停。
                PhoneCastService.start(PhoneCastActivity.this, newServer, device);
                runOnUiThread(() -> {
                    if (isFinishing()) return;
                    connected = true;
                    pollFailures = 0;
                    episodeTitle.setText(titleText());
                    deviceList.setVisibility(View.GONE);
                    retrySearchButton.setVisibility(View.GONE);
                    remoteControls.setVisibility(View.VISIBLE);
                    updateEpisodeButtons();
                    setStatus("已投到「" + device.displayName() + "」。手机已暂停本地播放，声音从电视出。");
                    handler.removeCallbacks(poller);
                    handler.post(poller);
                    // 顺带读一次音量初始化滑杆
                    if (device.renderingControlControlUrl != null && !device.renderingControlControlUrl.isEmpty()) {
                        work.execute(() -> {
                            try {
                                String response = DlnaClient.postSoap(device.renderingControlControlUrl,
                                        renderingType(), "GetVolume", DlnaSoap.getVolume());
                                int volume = DlnaClient.parseVolume(response);
                                if (volume >= 0) runOnUiThread(() -> volumeBar.setProgress(volume));
                            } catch (Exception ignored) { }
                        });
                    }
                });
            } catch (Exception failure) {
                if (startedServer != null && startedServer != server) startedServer.stop();
                runOnUiThread(() -> {
                    if (isFinishing()) return;
                    String message = failure.getMessage() == null ? "" : failure.getMessage();
                    if (message.startsWith("电视") || message.startsWith("已") || message.contains("电视")) {
                        setStatus(message + " 可以换一台设备，或退出后在手机上看。");
                    } else {
                        setStatus("连不上这台设备。请确认电视还开着、接收端没退出，并和手机连在同一个 Wi-Fi，再重新搜索试试。");
                    }
                    remoteControls.setVisibility(View.GONE);
                    deviceList.setVisibility(View.VISIBLE);
                });
            }
        });
    }

    private String avTransportType() {
        return device == null || device.avTransportServiceType.isEmpty()
                ? DlnaSoap.AV_TRANSPORT : device.avTransportServiceType;
    }

    private String renderingType() {
        return device == null || device.renderingControlServiceType.isEmpty()
                ? DlnaSoap.RENDERING_CONTROL : device.renderingControlServiceType;
    }

    /** 当前集对应的本机服务；在线的先（在后台线程）经站点接口核验真实地址。失败返回 null。 */
    private CastHttpServer buildServerForCurrent() throws Exception {
        Map<String, String> headers = new java.util.LinkedHashMap<>();
        headers.put("User-Agent", PhoneMediaHeaders.userAgent(this));
        headers.put("Referer", PhoneMediaHeaders.REFERER);
        headers.put("Accept-Language", "zh-CN,zh;q=0.9");
        if (onlineMode) {
            String url = currentUrl;
            String kind = currentKind;
            // URL 为空或是网页内 blob 时，统一经站点 /api/play 重新解析当前集。
            if (url == null || url.isEmpty() || url.startsWith("blob:")) {
                JSONObject resolved = PhoneDownloadResolver.resolve(this, showId, currentEpKey, line, title, currentEpLabel,
                        "https://zhuiju.dpdns.org/");
                if (resolved == null || resolved.optString("url").isEmpty()) return null;
                url = resolved.optString("url");
                kind = resolved.optString("kind");
                currentUrl = url;
                currentKind = kind;
            }
            boolean hls = "hls".equals(kind) || url.toLowerCase(java.util.Locale.ROOT).contains(".m3u8");
            return hls ? CastHttpServer.forRemotePlaylist(url, headers) : CastHttpServer.forRemoteFile(url, headers);
        }
        JSONObject item = localEpisodes.optJSONObject(episodeIndex);
        if (item == null) return null;
        String path = item.optString("path");
        File file = new File(path);
        if (path.toLowerCase(java.util.Locale.ROOT).endsWith(".m3u8")) {
            return file.isFile() ? CastHttpServer.forLocalPackage(file) : null;
        }
        return file.isFile() ? CastHttpServer.forLocalFile(file) : null;
    }

    private void switchEpisode(int target) {
        if (target < 0 || target >= episodeCount() || target == episodeIndex) return;
        if (device == null || !connected) return;
        episodeIndex = target;
        durationMs = -1;
        positionMs = 0;
        if (onlineMode) {
            currentEpKey = remoteEpKeys[target];
            currentEpLabel = remoteEpLabels[target];
            currentUrl = "";
            currentKind = "";
        } else {
            JSONObject item = localEpisodes.optJSONObject(target);
            if (item != null) {
                currentEpKey = item.optString("epKey");
                currentEpLabel = item.optString("epLabel");
                if (title.isEmpty()) title = item.optString("title");
            }
        }
        episodeTitle.setText(titleText());
        setStatus("正在切换到" + titleText() + "…");
        updateEpisodeButtons();
        resolveAndStart(0);
    }

    private void chooseEpisode() {
        List<String> labels = new ArrayList<>();
        if (onlineMode) {
            Collections.addAll(labels, remoteEpLabels);
        } else {
            for (int i = 0; i < localEpisodes.length(); i++) {
                labels.add(localEpisodes.optJSONObject(i).optString("epLabel"));
            }
        }
        new AlertDialog.Builder(this)
                .setTitle("选集（投到电视上看）")
                .setItems(labels.toArray(new String[0]), (d, which) -> switchEpisode(which))
                .setNegativeButton("取消", null)
                .show();
    }

    private void updateEpisodeButtons() {
        previousButton.setEnabled(episodeIndex > 0);
        previousButton.setAlpha(episodeIndex > 0 ? 1f : 0.35f);
        nextButton.setEnabled(episodeIndex + 1 < episodeCount());
        nextButton.setAlpha(episodeIndex + 1 < episodeCount() ? 1f : 0.35f);
    }

    // ---------- 遥控 ----------

    private void togglePlayPause() {
        if (device == null) return;
        if (tvPlaying) {
            soapCall("Pause", DlnaSoap.pause(), avTransportType(), () -> { tvPlaying = false; syncPlayButton(); });
        } else {
            soapCall("Play", DlnaSoap.play(), avTransportType(), () -> { tvPlaying = true; syncPlayButton(); });
        }
    }

    private void soapCall(String action, String body, String serviceType, Runnable onDone) {
        work.execute(() -> {
            try {
                DlnaClient.postSoap(device.avTransportControlUrl, serviceType, action, body);
                if (onDone != null) runOnUiThread(onDone);
            } catch (Exception failure) {
                runOnUiThread(() -> setStatus(failure.getMessage() == null
                        ? "电视没有响应，请确认电视还开着。"
                        : failure.getMessage()));
            }
        });
    }

    private void pollOnce() {
        work.execute(() -> {
            try {
                String positionXml = DlnaClient.postSoap(device.avTransportControlUrl, avTransportType(),
                        "GetPositionInfo", DlnaSoap.getPositionInfo());
                long pos = DlnaClient.parsePositionMs(positionXml);
                long dur = DlnaClient.parseDurationMs(positionXml);
                String state = null;
                try {
                    String infoXml = DlnaClient.postSoap(device.avTransportControlUrl, avTransportType(),
                            "GetTransportInfo", DlnaSoap.getTransportInfo());
                    state = DlnaClient.parseTransportState(infoXml);
                } catch (Exception ignored) { }
                pollFailures = 0;
                long shownPosition = pos >= 0 ? pos : positionMs;
                boolean playing = "PLAYING".equals(state);
                runOnUiThread(() -> {
                    if (isFinishing() || finishingCast) return;
                    if (pos >= 0) positionMs = pos;
                    if (dur >= 0) durationMs = dur;
                    tvPlaying = playing;
                    syncPlayButton();
                    clockView.setText(PhoneOfflinePlayerActivity.timeLabel(shownPosition, durationMs));
                    if (!scrubbing && durationMs > 0) {
                        progressBar.setProgress((int) Math.min(1000, shownPosition * 1000 / durationMs));
                    }
                });
            } catch (Exception failure) {
                pollFailures++;
                if (pollFailures == 3) {
                    runOnUiThread(() -> setStatus("电视好像连不上了（可能已关机或退出了接收端）。点「退出投屏」回手机从当前进度接着看。"));
                }
            }
        });
    }

    private void syncPlayButton() {
        playPauseButton.setText(tvPlaying ? "❚❚" : "▶");
    }

    // ---------- 退出 ----------

    private void exitCast() {
        if (finishingCast) return;
        finishingCast = true;
        // 用户退出即停：前台服务停服务器、放锁、撤通知（与通知栏「停止投屏」同一路径）。
        PhoneCastService.stop(this);
        handler.removeCallbacks(poller);
        Intent result = new Intent();
        result.putExtra("positionMs", positionMs);
        result.putExtra("epKey", currentEpKey);
        result.putExtra("episodeIndex", episodeIndex);
        if (!onlineMode) {
            JSONObject item = localEpisodes.optJSONObject(episodeIndex);
            if (item != null) result.putExtra("id", item.optString("id"));
        }
        setResult(Activity.RESULT_OK, result);
        DlnaDevice.Info chosen = device;
        if (chosen != null && connected) {
            setStatus("正在退出投屏…");
            work.execute(() -> {
                try {
                    DlnaClient.postSoap(chosen.avTransportControlUrl,
                            chosen.avTransportServiceType.isEmpty() ? DlnaSoap.AV_TRANSPORT : chosen.avTransportServiceType,
                            "Stop", DlnaSoap.stop());
                } catch (Exception ignored) { }
                runOnUiThread(this::finish);
            });
        } else {
            finish();
        }
    }

    @Override public void onBackPressed() {
        exitCast();
    }

    private void setStatus(String message) {
        statusView.setText(message);
    }

    String localLanIp() {
        try {
            WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
            if (wifi != null && wifi.getConnectionInfo() != null) {
                int ip = wifi.getConnectionInfo().getIpAddress();
                if (ip != 0) {
                    return (ip & 0xff) + "." + ((ip >> 8) & 0xff) + "." + ((ip >> 16) & 0xff) + "." + ((ip >> 24) & 0xff);
                }
            }
        } catch (Exception ignored) { }
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces.hasMoreElements()) {
                NetworkInterface ni = interfaces.nextElement();
                if (!ni.isUp() || ni.isLoopback() || ni.isVirtual()) continue;
                Enumeration<InetAddress> addresses = ni.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    InetAddress address = addresses.nextElement();
                    if (address instanceof Inet4Address && !address.isLoopbackAddress()) {
                        return address.getHostAddress();
                    }
                }
            }
        } catch (Exception ignored) { }
        return "";
    }

    @Override protected void onDestroy() {
        handler.removeCallbacks(poller);
        releaseMulticastLock();
        // 系统回收页面（非用户退出）时不准停服务器——它已转交前台服务继续供流；
        // 用户退出投屏时 finishingCast 已为真、服务会停服务器，这里再停一次也幂等。
        if (server != null && (finishingCast || !connected)) server.stop();
        work.shutdownNow();
        super.onDestroy();
    }
}
