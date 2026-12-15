# build31 下载返修复审请求

固定 HEAD：请以当前 HEAD 全量复核，分支 `fix/android-download-b31`。提交顺序：
- 红测 `b76cb85`：跨子域 `.png` BYTERANGE真实形状；`97575d7`：HTTP502/安全日志/retry文案；`a434de2`：首审两处返修红测（CIDR公网邻址、清单与分片502队列原因）。
- 修复 `d6e29b8`；首审返修 `6c169fe`（精确CIDR及HTTP先分类）；版本/交付配置 `7a2bd22`（Phone 0.1.20/code31、仅版本契约断言迁移、Phone release non-debuggable且沿用Android debug签名身份）。

首审审核开发二回执 `76853ecc-20e0-48af-8d5a-c5c36adc8dd3` 不通过的两点已分别先红后修：
1. `PhoneCdnDownloadTest.publicDnsCidrBoundariesDoNotRejectAdjacentCdnAddresses` 在旧过滤上拒绝邻接公网地址；精确过滤修后与`reservedDnsCidrsRejectTheirFirstAndLastAddresses`通过。边界涵盖192.0.0.0/24的特殊全球可达.9/.10例外、192.0.2.0/24、192.88.99.0/24、198.18.0.0/15、198.51.100.0/24、203.0.113.0/24；邻接地址通过。
2. `hlsPlaylist502PersistsUnavailableReasonInQueue`、`hlsRangeSegment502PersistsUnavailableBeforeInspectingRange` 在旧实现均失败于错误队列文案；修复后先分类HTTP状态再解析Content-Range，两个用例均验证最终SQLite失败原因准确为`线路暂时不可用（HTTP 502）`，不会读错误响应的Content-Range。

证据：`build31-review-r1-red.log`及results目录（退出1，3个业务断言失败，1项边界拒绝用例通过）；`build31-review-r1-green.log` exit0。全量当前固定HEAD：`G-phone-full.log` exit0；13份JUnit XML **145 tests / 0 failures / 0 errors / 0 skipped**，摘要及逐份SHA在`G-results/summary.json`。`G-lint-tv.log` exit0，lint 0 errors / 32 warnings、TV Java compile成功。`G-silent-decode.log`：新跨子域生产HTTP Range离线包及原H.264 TS均由ffprobe识别为H.264 1280x720，FFmpeg `-an`解码exit0。Gradle与FFmpeg均经memcap.py 2048MB。

行为覆盖：保留所有原有网络拒绝断言；同一可注册域不同子域放行、不同可注册域拒绝，HTTPS/默认端口/无用户信息/无fragment、IP/localhost/私网仍拒绝。544段PNG伪装URL和各自verify参数解析；Range必须精确206/Content-Range/长度（bytes=68-71），禁止把整PNG当段；完整已核验segment可断点恢复，失效/不完整段重取完整BYTERANGE；本地HLS包仅相对.ts媒体段、无远端地址/verify/BYTERANGE并由Media3解析和静音解码。私网DNS与混合结果拒绝；OkHttp生产HTTP层关闭代理、redirect并校验实际DNS全部地址。安全日志tag ApuDownload仅phase/host/status/异常类型，不记录URL/query/verify/Cookie/Throwable；resolver及HLS清单/Range分片502状态和队列文案均有测试。

唯一版本断言从30迁31及方法名调整按Ken最新明确要求执行，旧图标和其他断言未改。旧APK phoneDebug确为debuggable；新包将为phoneRelease、debuggable=false，继续用上一包相同debug签名证书确保可覆盖安装。

请只读复核代码/diff/提交及上述已存证据，不碰设备/模拟器/云CI/ios，不合并main。重点判断CIDR范围准确性、502异常传播/用户文案、跨子域Range取段及恢复、安全日志敏感信息边界、release签名与不可调试配置。通过后才创建独立release worktree复跑门禁并打包。