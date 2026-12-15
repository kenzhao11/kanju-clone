# 0.1.21 build32 离线转封装说明（REG-040）

## 问题与根因（代码核查）

`HLSDownloader.finalize` 旧实现：把解密后的分片按字节首尾拼成一个文件就完事，
没有转封装。TS 源拼出的其实是裸 MPEG-TS（无索引、接缝处时间戳跳变，尤其带
EXT-X-DISCONTINUITY 时）；fMP4 源拼出的是初始化段 + 一串 moof/mdat 的分片文件，
也不是普通 MP4。1 倍速 AVPlayer 靠容错扛得住，2.5/3 倍速解码压力翻倍还要反复
跨接缝对时 → 偶发卡顿，4K 更明显。MP4 直链是完整文件，不走这条路，本版不动。

## 选型

- **AVAssetReader → AVAssetWriter 直通转封装**（`ios/ZhuijuAI/HLSRemuxer.swift`）：系统 API
  直接读拼接后的 TS/fMP4 文件，把音视频样本原样（passthrough，不重新编码）写成带完整索引、
  moov 在文件头的普通 MP4。画质/体积不变。
- **不引入第三方库**：ffmpeg-kit 官方已停更且二进制会涨数十 MB；系统 API 包体积增量为 0
  （仅新增一个 Swift 文件）。许可证无新增第三方（hls.js 的既有 MIT 不变）。
- **不手写 TS 解复用**：手写需要 Annex B→AVCC、SPS/PPS/HVCC 组装、ADTS 解析，代码量和
  出错面都远超系统路径，且在本机无法编译验证。系统路径够用，所以不用本地小服务备选
  （任务书说备选要先问 Ken，本版不启用）。
- **时间戳连续化**：`RemuxTimestampNormalizer` 按全局时间线 rebase：第一条样本为原点；
  PTS 回跳超过 0.25s 就接在上一片结束处；前跳超过 2s 就塌回上一片结束处；
  音视频交错小间隔原样保留；DTS 与 PTS 的差（B 帧）不变，会话起点取位移后最小 DTS≥0。
- **失败不丢数据**：转封装任何一步失败（读不了、写不了、空间不足）都保留拼接文件当备用，
  完成事件照常发，记录 meta 标 `remux=fallback`（界面可理解为「未优化」），文件仍可播。
- **空间门槛**：转封装前要求剩余空间 ≥ 文件大小 + 64MB，不足就跳过保留拼接文件。

## 新下载流程（HLSDownloader.finalize）

解密分片 → 写临时拼接文件（`*.concat-part`）→ 空间足够则 `HLSRemuxer` 转封装到 `剧名 第X集.mp4`
→ 成功删拼接文件、标 `remux=done`；失败/空间不足把拼接文件改名为目标 .mp4、标 `remux=fallback`。
合成中途删集/换代由既有 generation 守卫挡住（晚到的完成回调删临时文件、不发完成事件）；
进程中途被杀重启后 phase=finalize 会从分片重拼一遍再转（幂等，不会拿半截文件冒充完成）。

## 旧下载迁移

App 回到前台/页面加载时（`WebViewController`）触发 `MediaDownloader.migrateOldDownloads`：
逐个（一次一个）处理 `done` 且未标记的记录——正在播的跳过；文件头是标准 MP4 的标 done 不动；
TS/fMP4 的转封装到同名 .mp4（只换扩展名，仓库路径/片库「剧名 第X集」不变），成功后删旧文件、
更新记录 path/name/size 并刷新界面；失败标 fallback 保留原文件；空间不足跳过。
进度记录（`kj-ios-offline-progress`，按剧+集号）不存文件名，迁移后续播位置不变。

## 测量（先行）与验收边界

任务书要求的真机测量（3 样本 × 1x/3x 各 5 分钟看 dropped frames/stalls）本机做不了：
Windows 环境没有 iOS 真机/模拟器通道，站点片源又需要登录态。本版把测量仪器先装上：

- `OfflinePlayerViewController`（Debug 构建）：KVO 统计 `timeControlStatus` 变
  `.waitingToPlayAtSpecifiedRate` 的次数与总时长；每 30 秒及退出播放器时用 NSLog 输出
  `[OfflinePlayerStats] ctx=… ep=… rate=… droppedVideoFrames=… stalls=… waitingCount=… waitingSeconds=…`
  （取自 `AVPlayerItem.accessLog().events` 汇总）。真机验收的取数方法：Debug 装包后在
  Xcode 控制台或 `idevicesyslog | grep OfflinePlayerStats` 按此格式抓日志。
- `AVPlayerItem.audioTimePitchAlgorithm = .timeDomain` 显式设置；切倍速只改 `player.rate`，不重建 item（原有行为，保持）。

### 修复前代码证据表（代替真机样本数，作为先行判断）

| 样本类型 | 落盘容器（修复前） | 索引/moov | 接缝时间戳 | 预期高速表现 |
| --- | --- | --- | --- | --- |
| HLS·TS（如 4K 官方线） | 裸 MPEG-TS 拼接，名 `.ts` | 无 | 跳变（DISCONTINUITY 更甚） | 顿（待真机日志证实） |
| HLS·fMP4（EXT-X-MAP） | init+moof/mdat 拼接，名 `.mp4` | 仅 init moov | 分片 DTS/PTS 各自为政 | 可能顿 |
| MP4 直链 | 完整 MP4 原文件 | 有 | 连续 | 不卡（判断对照组） |

真机验收时若 MP4 直链在 3x 也大量 droppedFrames，说明根因不在容器，按任务书停下报 Ken。

## 验收清单（装 build32 后）

1. 新下一集 HLS 片源：完成后文件能播、能拖、续播在；1x/2.5x/3x 各播 5 分钟抓
   `[OfflinePlayerStats]` 日志，前后对比 dropped/stalls/waiting（旧拼接文件用同一集旧包数据对照）。
2. 旧下载：回前台后自动逐个迁移，迁移完仍能播、进度条续播位置不变；正在播的那集不被迁移。
3. 导出的 MP4（分享/打开方式）用系统播放器和 mpv 能打开；转封装失败的备用文件同样可播（日志里 meta=fallback）。

## build33 补充（REG-041：finalize 分片消失 / 批量下载）

- 根因：真实 showId 长 >100 字符，旧 `segmentDirectory` 截前 80 字符导致同一部剧所有集共用
  一个分片目录；并发下载互相覆盖，先完成的 `finish()` 删掉共享目录，其他集 finalize 报
  `seg-N.part` 不存在。现目录名带完整 id 的 FNV-1a 摘要，目标文件名超长也带摘要。
- finalize 前逐片核对，缺片只重下缺的片；`resume/begin` 在 finalize 期间不改阶段/不换代/不删目录；
  `HLSRemuxer` 的 `sessionShift` 改局部值，并发 remux 不串扰。
- Release 日志：`[HLSFinalize] remux=done|fallback elapsed=…`、`[HLSDir] remove …`、
  `[OfflinePlayerStats]`（30s/切倍速/退出）。
- 「已使用」= `Documents/Downloads` 普通文件大小之和（原生算好推给网页）。
- 详情页/播放页点已下载集 → 原生离线播放器（播放列表=该剧所有已下载集）；未下载/文件被删回退在线；
  续播进度与在线共用 `kj-progress`（登录时同步 `/api/user/progress`）。

## build34 补充（REG-042：新下载文件黑屏不可播）

- **根因**：归一化器按 PTS 判接缝，B 帧重排导致 PTS 正常回退被误判成接缝；fallback 把裸 TS 命名成 `.mp4`；
  finalize 没有用 AVURLAsset 验证产物可播；离线播放器失败被当成播完自动跳集。
- **修复**：归一化改按 DTS 判接缝（旧 PTS 单测保留）；fallback 按源容器 `.ts`/`.mp4`；
  新增 `HLSOutputValidator`（isPlayable=true、duration>0，12s 超时）与 `HLSFinalizePolicy`，
  remux=done 与 fallback 都必须验证通过才标「已下载」，否则标失败并写原因；
  离线播放器监听 item failed，显示「本集文件无法播放」并停在本集（详情页进入提示可改在线播）。

## build35 补充（REG-043：4K HLS 离线下载全灭——TS 主路 remux）

- **真实现象（build34 真机验收）**：云初令（默认 2160P HLS）第 4/5/6 集下完后全部
  「合成后的文件无法播放（AVFoundation 打不开）」，系统日志 `AVFoundationErrorDomain -11828`。
  build34 的验证闸门正确地没有把坏文件标「已下载」，但等于 4K HLS 一集都下不了。
- **ffprobe 证据**（`ios/build35-evidence/ffprobe-yunchuling2160.txt`，对仓库 fixture
  `ios/Tests/yunchuling2160.ts` 前 2 分片复跑）：容器裸 MPEG-TS（Program 1 / Service01 FFmpeg），
  视频 HEVC Main@L150、3840×1608、25fps、`has_b_frames=5`、codec_tag `0x43564548`，
  首 PTS 1.56s / DTS 1.40s，317 个视频包 DTS 全程单调递增、PTS−DTS 最大 0.76s（B 帧重排），
  seg0 末 DTS 9.04s → seg1 首 DTS 9.08s（差一帧，分片间连续）；音频 AAC LC、44100Hz 双声道
  （ADTS，tag `0x000F`），540 包 DTS/PTS 均为 1.56s 起。分片由 `EXT-X-BYTERANGE` 从
  `.png` 伪装文件切出（前 68 字节头之后），无加密、无 `#EXT-X-DISCONTINUITY`。
  `ffmpeg -c copy` 能转 MP4（电脑侧），问题只在 iOS AVFoundation 读不了本地 TS。
- **模拟器证据**（run 49494988045，commit `c197f8b`，`Build35DiagTests` 通过、
  `Build35RemuxTests` 红）：`AVURLAsset` 对裸 .ts 报 -11828、对本地 m3u8 tracks 为空——
  iOS 只在流式 HLS 里解 TS，不读本地 TS 文件（REG-042 只靠代码推断、未附此证据）。
  自写解复用后又实测：把完整 MP4 `esds` 当 magic cookie 喂给
  `CMAudioFormatDescriptionCreate` 会打 `MP4AudioESDS::Deserialize: the ES_Descriptor tag
  is incorrect`，writer 随后不再消费视频（`video-not-ready`）。
- **主路修复（build35）**：`TSRemuxer.swift` 进程内解 MPEG-TS → PES 组样本 →
  视频 Annex B 转 AVCC（HEVC 参数集走 `CMVideoFormatDescriptionCreateFromHEVCParameterSets`，
  输出 sample entry 由系统写 `hvc1`；H.264 同理走 `...FromH264ParameterSets`）→
  音频 ADTS 去头、magic cookie 只给 AudioSpecificConfig 本体（2 字节，MP4 的 `esds`
  由 AVAssetWriter 生成）→ 双轨按全局 DTS 合并追加（避免单轨直追加时 writer 等另一轨
  饿死）、每轨独立 DTS 归一化器、会话位移 0.5s 余量；失败打完整 NSError
  （`[TSRemuxer] fail reason=... writerError=domain code=... underlying=...`）与首个失败样本时间戳。
  fMP4/MP4 输入仍走 AVAssetReader 老路，不回退 build32–34 已过的行为。
- **备用路不能是 .ts（本版不做，等 Ken 拍板）**：remux 失败时保留裸 .ts 在 iOS 上播不了
  （AVFoundation 不支持本地 TS 文件，验证闸门会标失败、不冒充已下载），所以 .ts 只能留作
  诊断/重转素材，不能当离线播放备用。三个候选：
  1. **本地分片 + 本地播放清单**（推荐，若再出现新线路转不动）：finalize 不拼文件，
     改为写一份本地 `.m3u8` 指向已落盘分片，离线播放时用本机回环 HTTP 小服务
     （或 `AVAssetResourceLoaderDelegate`）供给分片与清单。代价：新增一个只服务
     `127.0.0.1` 的静态服务组件（生命周期、端口、ATS 本地网络豁免），回环端口在后台
     播放时要保活；好处：不用二次拷贝（省一份临时空间）、分片本就在盘上、队列逻辑
     几乎不动、AVPlayer 走系统 HLS 时间线（拖进度/倍速原生行为）。
  2. **`AVAssetDownloadURLSession` 官方 HLS 离线**：系统托管下载与存储。代价最大：
     要替换现有自研下载队列（进度/续传/删除/迁移语义全变），存储位置不透明，
     与现有「我的下载」记录体系整合成本高。**不推荐**。
  3. **只在外部播放器打开 .ts**：零开发，但 App 内离线播放器播不了、体验割裂。否决。
- **面板与「我的下载」同源（REG-043 附带）**：原生快照层把「记录 done 但文件不存在」
  降级为 failed 且清空 path（`MediaDownloader.snapshotEffectiveStatus`），前端对账只在
  failed/cancelled 或 done-无-path 时清片库条目；活跃状态不误删（迟到快照会把刚完成的
  集打回「解析中」，REG-008 的 `bootstrap.test.mjs` 用例守着）。
