# 真实浏览器批量两集完整下载验收证据（2026-12-16）

对应审核开发二复审第 7 项：此前只有 Node 路径实测与摘要、无原始日志/脚本，
且未覆盖真实 Chrome 的目录授权与写盘。本目录是同一次实测的原始证据。

## 实测方式（原始脚本）

- 脚本：`harness.html`（入库副本；实测时在仓库根目录执行，导入路径 `./src/episode-download.js`，
  入库副本在子目录故改为 `../../src/episode-download.js`，逻辑一致，见文件头注释）。
- 入口：实测在仓库根目录起静态服务 `python -m http.server 8731 --bind 127.0.0.1`，
  用桌面 Chrome（158.0.0.0）打开 harness 页面。
- 用户动作链（电脑自动化留痕）：点「选择文件夹并开始批量下载两集」→ 系统文件夹选择器
  选定空目录 `apu-batch-evidence-20261216` → Chrome 权限气泡「允许此网站修改文件」点「允许」。
- 代码路径：与播放页完全共用 `src/episode-download.js` 的
  `pickDownloadDirectory`（`showDirectoryPicker({mode:'readwrite'})`）、
  `EpisodeDownloadQueue`（并发 2）、`downloadEpisode`、`createDirectorySinkFactory`；
  解析走 staging `kanju-api-staging.kenzhao123.workers.dev/api/play` 匿名解析，
  MP4 按模块既有顺序先走该服务 `/api/download` 签名转发、失败退直链。
  边界：未走线上播放页选集面板 UI（该面板有登录门），浏览器侧走的是同一组下载模块 API。

## 结果（原始输出）

- `batch-evidence-manifest.json`：harness 结束后写进所选目录的清单（原始文件复制入库），
  含两集状态、文件名、字节数、时间戳、UA 与全部过程日志；直链只记域名、令牌只记有无，不含地址与令牌原文。
- `ffprobe-ep1.txt` / `ffprobe-ep2.txt`：两集落盘文件的 ffprobe 原始输出（format+streams）。
- `SHA256SUMS.txt`：两集文件 sha256（配合上面字节数可独立核对完整性；大文件本体不入库）。
- 页面过程与完成状态见同目录 `browser-final.png`（实测完成时桌面 Chrome 截图）。

两集均为《今天是太阳雨》第 1、2 集、1080P-官方V 线路 MP4，同一目录句柄并行落盘。

## 实测数字（2026-12-16 凌晨，桌面 Chrome 158.0.0.0，Windows）

- 时间窗：2026-12-15T18:00:49Z 开始点选目录，18:01:42Z 选定目录并点「允许」，
  18:07:51Z 两集全部完成（清单 `startedAt`/`finishedAt` 为此窗）。
- 第1集：`阿噗影视_今天是太阳雨_第1集.mp4`，970,104,587 字节，done（18:04:36Z 落盘完成）。
- 第2集：`阿噗影视_今天是太阳雨_第2集.mp4`，1,104,592,948 字节，done（18:07:50Z 落盘完成）。
- ffprobe：两集均为 h264（High）1920x1080 25fps + AAC 44.1kHz stereo，
  时长分别 2780.8s / 3161.6s（见 `ffprobe-ep1.txt`、`ffprobe-ep2.txt` 原始输出）。
- 字节数与此前 Node 路径实测逐字节一致，且 `SHA256SUMS.txt` 给出两集 sha256 供独立核对。
- 落盘大文件本体暂留在本机 `C:\Users\kenzh\Downloads\apu-batch-evidence-20261216\`
  供复核（未入库），审核确认后可删。
- 清单内日志截到写清单时刻（两集 done 行已含在内）；最后两行
  （清单已写入、全部结束）在 `browser-final.png` 截图尾部可见。
