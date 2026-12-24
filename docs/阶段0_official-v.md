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

- 现状：`worker/api/src/index.js` 的 `inspectMp4()` 仅在 `sniff(buf, ct)` 检出 `image`（要求 `image/*` 且 JPEG/PNG 头）时报 `placeholder_image`；如果服务端给 `Content-Type: image/jpeg` 但前 64 字节是 `ftyp`（字节伪装成图片扩展名），`sniff()` 直接返回 `mp4` 并 `ok:true`。
- 规则：对 MP4 候选，响应 `Content-Type` 为 `image/*` 或不是 `video/*`（例如 `application/octet-stream`、空值）时，**绝不能 `verified:true` 进 `ok:true` 首选路径**。将这类候选标为 `untrustedContentType` / `ok:false`（降级为末位兜底候选，排在所有 `video/*` 正常线路之后），同时在 `selectPlayable` 与早返回快路径（`earlyCandidates`/`acceptable`）中让有正常 `video/*` 候选优先，避免 `originDefault` 或高清晰度标签让伪装线路排第一。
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

- 现状 `src/pages/player.js`：首条线路只有 **12 秒** `startFailureTimer`（且以 `playing` 清除，卡 00:00 或极慢无元数据时等待过久），并且 `switchToNextLine()` 只在循环内最多尝试 `MAX_AUTO_ALTERNATIVES = 4` 条候选，超出 4 条后即使还有未试线路也会报「所有线路均播放失败」。
- 修改：
  1. 每次挂载新播放地址后启动 **8 秒 `loadedmetadata` 看门狗**：8 秒内未收到 `loadedmetadata`（`video.readyState < 1`）即判该线路起播超时，标记该线失败并触发 `switchToNextLine()`；一旦 `loadedmetadata`（或 `playing`）到达立即清除定时器。
  2. 自动换线遍历**全部剩余未试候选**，直到有一条起播成功，只有所有候选（含补拉完整线路列表后的候选）全部失败才提示失败。

## 5. 测试与 CI 计划

1. 测试先行：新增 `ios/Tests/PlaybackTests.swift` XCTest 复现用例（模拟 `/api/play` 返回图片 `Content-Type` 语义的伪装线路导致 8 秒无 `loadedmetadata` 时自动切下一线路），并补 Node 后端选线/转发/8 秒看门狗用例；先提交推送观察 CI 红（证明新用例在旧实现上失败）。
2. 再提交实现修复、`ios/REGRESSIONS.md` 记录（REG 编号递增）与清理正式 D1 错误缓存验证记录；推送后观察绿 CI（区分 `main` 既有基线/环境失败）。
3. 本地 `node --test ios/Tests/*.test.mjs Tests/*.test.mjs` 只允许已知失败（本次 `main` 基线实测 533 项，528 通过、5 项 `coverPathGuard` Windows EPERM 符号链接失败，任务允许最多已知 7 失败）。
4. Chrome 桌面（`--mute-audio`）验证《云初令》《新聊斋》第 1 集一次播放出画面并记录点击到首帧耗时；若因未登录站点 cookie 密码门或本机网络无法访问线上站点，则明确记录障碍与替代验证证据。
