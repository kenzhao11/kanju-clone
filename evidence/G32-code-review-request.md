# build32 代码复审请求

## 固定范围
- 工作树：`C:/Users/kenzh/Documents/worktrees/kanju-android-b32`
- 分支：`fix/android-download-b32`
- 固定 HEAD：`bc95a85c1c089e09df194860fa8defa4c21e71c9`（版本提交 `bc95a85`，修复 `2f55098`，红测 `785b3de`）
- 目标：0.1.21 / versionCode 32；不合并 main。

## 用户需求与验收点
1. Clash fake-ip：HTTPS域名合法时DNS `198.18.0.0/15` 可通过地址策略；普通私网、回环、链路本地、localhost、非HTTPS及直接IP字面量仍拒绝。已有 `PhoneCdnDownloadTest.reservedDnsCidrsRejectTheirFirstAndLastAddresses` 中的 `198.18.0.0`、`198.19.255.255` 两项旧拒绝断言与新需求相冲突。审核开发二已在本轮独立只读认可仅迁移这两项；其余8项保留，认可记录：`evidence/build32-assertion-review.md`。
2. `validateResolution` 为无效输入/响应、响应超限、showId不符、idx不符、verified=false、kind不为HLS、URL非法分别记录固定原因码；不输出签名URL、响应内容或Cookie。集号校验沿用服务端0基idx，页面第1集映射`epKey=0`，无1基/0基偏移推测。
3. Android下载请求经原生resolver入队，使失败持久化并显示失败可重试；已有failed任务点击时重试相同任务ID。标题移除`.ph-subtitle`元数据但保留剧名年份。HTTP500原有“线路暂时不可用（HTTP 500）”不变。
4. 保留所有原有业务断言；唯一两个CIDR冲突断言按预先批准迁移。版本测试只更新版本名和数值，原测试方法名、图标及其它业务断言均保留。

## 红绿与门禁证据
- 红测提交：`785b3debb3bcef49538a674668f935cee62099c3`。旧代码下PhoneBuild32Test 13项中10项业务失败、3项保留边界通过；Node真实bootstrap函数4项中3失败/1通过。原始证据：`evidence/build31-G32-red-valid.log`、`evidence/G32-red-results/`、`evidence/G32-ui-red.log`。
- 修复提交：`2f55098f2834c55bcbf0f8a038317cd3dc59fca3`。
- 版本/回归清单提交：`bc95a85c1c089e09df194860fa8defa4c21e71c9`。
- 定向PhoneBuild32Test、PhoneCdnDownloadTest、PhoneDownloadIntegrationTest：40项，memcap 2048MB，exit 0；`evidence/build31-G32-targeted-green.log`。
- 全量本地Phone + lint + TV Java编译：memcap.py 2048MB，Gradle exit 0；`evidence/G-phone-full.log`。JUnit XML 14份共158项、失败0、错误0、跳过0；`evidence/G-results/summary.json`保存逐份哈希；lint 0 errors / 32 warnings。
- 静音解码：`evidence/G-silent-decode.log`，memcap.py 2048MB，H264 1280x720下载范围包及基准TS均ffprobe/ffmpeg `-an`成功。
- 独立bootstrap真实函数Node子测4/4通过：`evidence/G32-ui-green.log`。证据文件摘要索引：`evidence/G32-evidence-manifest.txt`。
- 最终版本配置为0.1.21/code32，release `debuggable=false`，Phone复用原code31发布身份，后续须实际签包验一致。

## 请审核
只读复核固定HEAD与diff、红绿先后及日志、fake-IP允许/拒绝边界、日志脱敏、0基idx、失败持久化/重试、片名元数据过滤、旧断言保留及版本迁移。明确给出通过/不通过、逐项问题、审核回执。不要构建/测试、操作设备/模拟器、云CI或合并main。若本审核通道明确失败为503，则说明503并停止，以便按用户授权改派审核开发。
