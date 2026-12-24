# 阶段 0：官方V / 官方S 网页卡 00:00 定位与方案

日期：2026-12-24
基线：`origin/main` = `c14d1510cddb74dbbcb123078a72787b3ee639fe`（独立工作树 `kanju-official-v-play`，分支 `fix/official-v-play`）

## 1. 结论先行

官方V 返回的直链确实指向 MP4 字节流（文件头含 `ftypisom`），但源站响应头写的是 **`Content-Type: image/jpeg`**（URL 也是 `*.jpg~tplv-tlddhu82om-image.image` 形式）。后端 `inspectMp4()` 目前只用魔数 `ftyp` 判成 `mp4` 并返回 `ok:true, verified:true`，没有拦截非 `video/*` 的 `Content-Type`；浏览器 / iOS WKWebView 按 MIME 类型把它当图片处理，`<video>` 不触发 `loadedmetadata`，进度一直停在 `00:00`。

## 2. D1 `sources` 缓存统计（2026-12-24 只读查询）

表结构：`PRIMARY KEY(show_id, ep_idx, provider)`；`official-v` 的标签均为 `1080P-官方V`（含少量语言后缀），`bytevod-lv3` 为 `1080P-官方S`（含少量语言后缀）。

| 统计项 | 官方V (`provider='official-v'`) | 官方S (`provider='bytevod-lv3'`, 官方V无 bytetos) |
| --- | ---: | ---: |
| 总缓存条数 | 83 | 90 |
| 其中 `status='ok'` | 77 | 89 |
| 非 `ok`（`http_403` / `fetch_failed`） | 6（2 + 4） | 1（`http_403`） |
| `kind='mp4'` 标记条数 | 83（100%） | 90（100%） |
| 图片域名（`*.byteimg.com`）条数 | **83**（全部） | **0** |
| `bytetos.com` 域名条数 | **0** | **90**（`lf3/lf6/lf9/lf26-csp-sign.bytetos.com`） |
| URL 含 `.jpg` / `image.image` 路径的条数 | **83**（全部） | **0** |
| URL 以 `.mp4` 结尾或含 `.mp4?` 的条数 | **0** | **0** |
| 域名含 `bytetos` 且响应 `Content-Type: image/*` 的条数 | 0 | **0**（当前存储 URL 无扩展名，实际可播样本返回 `video/mp4`；403 样本为 `text/html`） |

### 2.1 现场 `Range: bytes=0-63` 复核 `Content-Type` 与魔数

对 173 条缓存（含过期/403 记录）并发只读探测前 64 字节：

| 分组 | 条数 | HTTP | 响应 `Content-Type` | 文件头魔数 |
| --- | ---: | ---: | --- | --- |
| 官方V `status=ok`（仍有效签名） | **6** | 206 | **`image/jpeg`** | **`ftyp`（isom MP4）** |
| 官方V `status=ok`（旧签名已过期） | 71 | 403 | `text/html` | `other` |
| 官方V `status=fetch_failed / http_403` | 6 | 未复测 | — | — |
| 官方S `status=ok`（旧缓存） | 89 | 403（其中刚验证过的样本直连/重签后 206） | 403 为 `text/html`；新签 `x-expires` 内样本为 `video/mp4` | `ftyp`（官方S 实测 `206 Content-Type: video/mp4`） |
| 官方S `status=http_403` | 1 | 未复测 | — | — |

结论：

- **官方V 有效缓存 100%（6/6 有效、77/77 `ok` URL 域名）落在 `byteimg.com` 图片域名上，`Content-Type` 为 `image/jpeg`**；这是卡 00:00 的直接片源原因。
- **官方S 的 `bytetos.com` 缓存本身不是图片**（路径无 `.jpg`、无 `image.image`），新签有效直链返回 `206 video/mp4`，`Access-Control-Allow-Origin: *`。部分旧缓存或 Worker 出口未带 Referer/UA 的复测返回 `403 text/html`（而非 `image/*`）。
- 缓存中**不存在 URL 以 `.mp4` 结尾的记录**，全是「扩展名/路径伪装成图片、或干脆无扩展名」的 CDN 直链；因此「是不是 MP4」不能看 URL 扩展名，也不能只看 `ftyp` 魔数。

## 3. 后端 / 缓存 / Worker 转发方案

### 3.1 `inspectMp4` 与选线降权

- 现状：`worker/api/src/index.js` 的 `inspectMp4()` 只按 `ftyp` 判断 MP4，未要求响应 `Content-Type` 为 `video/*`。
- 规则：对 MP4 候选，响应 `Content-Type` 非 `video/*` 时带 `untrustedContentType`，绝不能 `verified:true`、写入验证缓存或覆盖 `video/*` 候选；选线比较与 `originDefault` 快路径均将其放在末位。用户显式选该线路时可返回绑定具体 URL 的代理地址，API 仍标 `verified:false`。
- 缓存防线：`freshVerifiedRow()`、`cachedSourceUrl()`、`playFromVerifiedSources()`、`playFromVerifiedLineSource()` 一并拦截：
  1. 已知图片域名 `*.byteimg.com`（或 URL 路径含 `.jpg`/`image.image` 且非真实媒体验证）的旧 `sources` 记录不得再直接返回；
  2. 即使本地或线上 D1 残留旧 `status='ok'` 行，选线阶段也排除伪装地址，并在修复上线后对正式 D1 执行定向清理（本任务授权范围内只清理本次错误验证的 `official-v` 图片域名 `ok` 记录，清除前记录条数与范围）。

### 3.2 Worker 转发改为 `video/mp4` 且支持 Range 的评估

- 为什么需要：源站字节是合法 MP4（`ftypisom`），但上游 `Content-Type: image/jpeg`；在确认是 `ftyp` 且非真正图片的前提下，由 Worker 流式转发并把 `Content-Type` 改为 `video/mp4`，能让浏览器正常解码。
- 可行性：上游支持 HTTP `Range`（实测 `206 Partial Content`、`Content-Range: bytes 0-1023/468754915`、`Accept-Ranges: bytes`、`Access-Control-Allow-Origin: *`）。Worker 转发 GET/HEAD，透传请求的 `Range` 头，原样返回 `206`/`200` 状态及 `Content-Range`、`Content-Length`、`Accept-Ranges` 头，强制 `Content-Type: video/mp4`，并保留 `Access-Control-Allow-Origin`。
- 安全边界（必须遵守仓库「视频不随便经 Cloudflare 中转/不做开放代理」约定，见 REG-045）：
  - 不做公开任意 URL 代理；仅允许已验证为 `ftyp` 且非图片的直链（HMAC 签名 grant 绑定具体 URL + 过期时间，或严格限定媒体 host 与 `/api/play` 已签发结果）。
  - 仅支持 GET/HEAD 与有界 Range（拒绝超大/非法多段 Range），流式透传 body，不在 Worker 内存整文件缓冲。
  - 若转发链路/签名不可用，直接回退为「非 `video/*` 降权末位 + 8 秒自动换线」，不阻塞其他 `video/*` 线路。

## 4. 前端 8 秒无 `loadedmetadata` 自动切线

- 现状 `src/pages/player.js`：首条线路有 12 秒 `startFailureTimer`，且 `switchToNextLine()` 最多尝试 `MAX_AUTO_ALTERNATIVES = 4` 条候选。
- 修改：
  1. 每次挂载新播放地址后启动独立 watchdog 模块提供的 **8 秒 `loadedmetadata` 看门狗**：未收到 metadata 即触发自动换线；generation/source attempt 不匹配时忽略旧定时器。
  2. 自动换线遍历**全部剩余未试候选**，直到有一条起播成功，只有所有候选（含补拉完整线路列表后的候选）全部失败才提示失败。

## 5. 测试与 CI 计划

1. 测试先行：已推真实 WKWebView + 受控 MP4 fixture 的 XCTest 复现提交 `ff1adeb`；CI `51511521878` 已进入 WKWebView simulator step，但截至 04:59Z 仍运行，尚未观察到红/绿结果。Node 用例覆盖 MIME 选线、Range 转发、HMAC 与 watchdog。
2. 修复实现、`ios/REGRESSIONS.md`、全量测试和绿 CI 尚待完成；本次不能声称“红后绿”闭环。
3. 本地 `node --test ios/Tests/*.test.mjs Tests/*.test.mjs` 只允许已知失败（本次 `main` 基线实测 533 项，528 通过、5 项 `coverPathGuard` Windows EPERM 符号链接失败，任务允许最多已知 7 失败）。
4. Chrome 桌面（`--mute-audio`）验证《云初令》《新聊斋》第 1 集一次播放出画面并记录点击到首帧耗时；若因未登录站点 cookie 密码门或本机网络无法访问线上站点，则明确记录障碍与替代验证证据。

### 本次执行补充（2026-12-24）

- 定向清理前 SELECT 命中 77 条；只删除 official-v/status=ok/kind=mp4/byteimg.com 错误验证记录，D1 返回 changes=77，复查 official-v/status=ok 为 0。官方S缓存未触碰。
- Worker 代理只签 https://*.byteimg.com URL，HMAC token 绑定 URL/30 分钟 TTL；仅 GET/HEAD、单 Range（64 MiB 上限），流式透传 body 并声明 video/mp4，不缓冲整片。以上是当前未推送实现评估，并非已发布服务行为。
- 公网 /api/health 可访问；zhuiju.dpdns.org 播放页面受 zj_auth 密码门保护，本机 Chrome profile 未找到该 cookie，线上内容播放验证受登录态阻碍。
- 静音 headless Chrome 打开《云初令》第1集播放页，实际显示站点密码输入框；未尝试破解/绕过密码门。匿名 API 替代证据：《云初令》第1集返回有效 HLS、`verified=true`；《新聊斋》第1集返回有效 HLS、`verified=true`、Worker 首片探测 342ms。API 结果不等于真实 Chrome 首帧，首帧时间未能记录，需登录态验收。

### 本轮补充验证（2026-12-24）

- Owner 提供密码后尝试通过站点密码门进行静音 Chrome 实播。播放器路由成功打开，但自动化等待 `#bigPlay` 可见时超时：元素存在但处于 `hidden` 状态；此次没有得到可确认的点击事件、`loadedmetadata`/首帧或拖动结果。因此《云初令》第1集与《新聊斋》第1集的真实播放、线路名称（是否 `1080P-官方V`）、代理响应和首帧耗时均未能验收，不能用 API 线路响应代替；没有记录或复述访问密码。
- 完整模拟器 XCTest run `51514613651` 终态为 **failure**。本次新增 `PlaybackTests.testImageContentTypeOfficialVStuckAtZeroSwitchesLineWithinEightSeconds` 失败根因已从日志确认：`PlaybackTests.swift:73` 将含 ES `export` 的模块脚本直接注入 WKWebView，报 `SyntaxError: Unexpected keyword 'export'`；属于本次测试注入方式问题。该 run 还存在 `InjectedUITests`、下载集成测试及其他既有 XCTest 失败，不能据此判为全套通过。
- 后续返工 run `51517276958` 终态为 **success**。这只确认返工提交对应 CI 通过，不改变上述 run 的失败结论，也不构成线上 Chrome 实播证据。
- Owner 再次提供生产访问密码后，以独立静音 Chrome profile 登录实测。实际页面是 `/player/?id=...&idx=0`，第一个可见详情播放按钮只放行播放守卫并滚动到播放器；之后再点中心播放控件才发 `/api/play`。云初令与新聊斋各触发 `/api/play?...&ep=0&quality=1080`，响应 HTTP 200，video 变成同源 `blob:`，但等候 10–15 秒后仍 `readyState=0`、`currentTime=0`、`videoWidth=0`、`videoHeight=0`、`video.error=null`；播放器显示 `00:00`。本次没有观测到 `loadedmetadata`/首帧，也没有出现可确认的 8 秒自动换线；因没有可 seek 的媒体时长/画面，拖动不可验证。接口 JSON 未成功采集，所以 provider/line、是否 `/api/mp4-proxy` 均不能断言；不能声称两集播放成功或记录首帧时间。未保存访问密码。
- 为修复上方 `export` 注入错误，`ios/Tests/PlaybackTests.swift` 将 watchdog 模块的 `export function` 改成 `window.createPlaybackStartWatchdog = function` 后以普通脚本注入；修复提交为 `60c33ea`。完整模拟器 run `51522848646` 已由推送触发，当前仍在跑，终态待 CI 返回；本轮本地 Node 全量测试除 5 个已知 Windows symlink `EPERM` 用例外通过。
- run `51522848646` 已结束 **failure**。新增官方V watchdog XCTest 不再报 `SyntaxError`，但在 `PlaybackTests.swift:278` 因等待 `playing` 事件失败；fixture-server 日志确认 `GET /sample.mp4?official-s` 返回 200。其余 XCTest/UI smoke 仍有多项失败，整体不绿。已将该测试改成验证切到官方S fixture 后触发 `loadedmetadata`，不再要求在 WKWebView 环境中一定触发 `playing`；该测试变更待新完整 CI 验证。
- 真实 Chrome（静音、独立临时 profile、登录门已通过）实测：**《云初令》第1集**单击详情页播放后 2.67 秒出现画面，`readyState=4,currentTime=1.4,1920×800`；`/api/play` HTTP 200 返回 `bytevod-lv3 / 1080P-官方S / kind=mp4`，源 host `lf9-csp-sign.bytetos.com`，未走 `/api/mp4-proxy`；seek 从 1.4 秒到 31.4 秒成功。**《新聊斋》第1集**首画面在 13.79 秒出现，`readyState=4,currentTime=1.4,1920×960`；完整 45 秒追踪观察到第一次 `/api/play` 于约 23.8 秒返回 `4K海外-官方C / kind=hls / lf1.wikjdd.cn`，第二次于约 40.1 秒返回 `bytevod-lv2 / 1080P-官方Z / kind=mp4 / p3-heycan-sign.byteimg.com`，最后画面 readyState=4、时间 16.3 秒；证明触发了自动换线并由第二线路正常起播，未走 `/api/mp4-proxy`。seek 从 1.4 秒到 31.4 秒成功。由于 API 响应首个较慢，第二部总点击到可见画面超过 8 秒，第二线路起播后成功；不应称为 8 秒首帧通过。两剧都没有请求官方V，所以不验证官方V 代理路径；不能将普通 mp4/HLS 成功外推为官方V 验收。
- 模拟器 CI `51522848646` 终态 failure；带 `export` 的 `SyntaxError` 已消失。新增 watchdog XCTest 的剩余失败是 `PlaybackTests.swift:278` 等不到 `playing`，而 fixture server 确认官方S fixture `GET /sample.mp4?official-s` 为 HTTP 200；已将用例改为验证切源后 `loadedmetadata`。此次全量 XCTest 82 项有 38 项失败（含其他既有 suites）；UI smoke 5 项有 3 项失败，含播放时间轴未推进。改动 commit `48e714d` 对应完整 workflow 正在运行：push run `51527423742` 与手动 run `51527453557` 截止记录时均 in progress。
