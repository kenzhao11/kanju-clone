# HBO 网页暂停修复与 7 项回归（fix/web-hbo-pause）

- 分支：`fix/web-hbo-pause`；修复提交：`115adbd`；红测提交：`2db71ad`
- 未改：`src/pages/player.js`、`player-policy.js`、`player-ctrl.js`、`runtime.js`、`api.js`、`auth.js`、`worker/`
- 回归记录返修要点：暂停后 `#player.is-playing` 会随 pause 取消，新增 `.pw.hbo-watching` 仅在用户放行后首次 playing 置上并在暂停/缓冲/换线/切集保持；详情页守卫拦截首次 `/api/play` 直到用户点击播放/选集；首页并行走同源 `/api/home-feed` 与 4 个快速 `/api/list` 栏（不再等 workers.dev 直连 feed）；重复提示只保留视频内 `#playStatus`；`#toast` 移入 `.pl-picture`；海报 `no-referrer` + SVG fallback；长集名卡片加宽并完整换行；换源弹层改为播放器内剩余高度滚动。
- 验证：`npm run build` 通过；`check-web-native-deps` 109/109；Node 测试 461 通过 / 7 旧失败；新增修复测试 8/8。
- 本地 1440/390 全流程：首页→详情→播放→点画面暂停→按钮暂停→空格暂停→继续→全屏中暂停→换线→切集，`.pw-stage` 始终可见；一次 `/api/play`（点击前 0 次，点击后 1 次）。
- 截图：`before/` 为 a23c0402 线上修复前，`after/` 为修复后本地构建；1–7 项各有对比；`metrics.json` 记录出内容与播放时间。
- 线路数（5 部片 `/api/lines` 总数 / 不可用）：新聊斋 34/0，现在就出发 第4季 31/4，复仇者联盟5 27/0，仙逆 34/0，云初令 34/0；DOM 渲染数=API 返回数，换源弹层可滚动看到全部（不再被 280px 裁切）。
