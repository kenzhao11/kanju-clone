# build32 下载真机返修计划

基线 0f90ae4，分支 fix/android-download-b32；唯一交付 0.1.21/code32 同证书、不可调试 APK。

## 范围与设计
- 公网 HTTPS 域名经 DNS 解析到 Clash fake-ip 198.18.0.0/15 时允许实际连接；URL 域名校验先执行，直接 IP URL 仍拒绝。仅对该精确网段例外，不放行私网、回环、链路本地、其他保留段。旧 publicAddress 保留原始拒绝策略，生产 DNS 增加有明确域名上下文的入口，旧拒绝用例保留且测试生产入口仍拒其他地址。若最终需要迁移旧断言，先交审核确认。
- validateResolution 每个拒绝路径记录固定原因码（不带返回内容、URL 查询参数、Cookie）。保留 showId/idx/verified/kind/URL 严格匹配。现有页面与 API 源码均使用 0 基 idx；补 0 基成功/不匹配拒绝测试，不猜测 +/-1。
- 检查下载网格从原生 failed 快照到状态文字及重试派发；片名读取排除 .ph-subtitle，保留合法片名中的年份，不用泛化正则删除年份。
- 每项先业务红测再修；旧测试、旧断言不删不跳不弱化。版本契约更新至 0.1.21/code32 单列提交并登记 android/REGRESSIONS.md。

## 阶段
1. 已完成：红测提交 `785b3de`；审核开发二只读认可仅迁移两条 fake-ip DNS拒绝旧断言，其余拒绝用例保留。
2. 已完成修复提交 `2f55098`：HTTPS域名允许fake-ip DNS解析；解析拒绝写固定原因码；Android请求走原生队列以持久化失败/原ID重试；去除标题内副标题元数据。PhoneBuild32/Cdn/Integration定向40项exit0。
3. 已完成版本与回归记录提交 `bc95a85`：Phone 0.1.21/code32。全Phone 158项、失败/错误/跳过均0；lint 0 errors/32 warnings；TV Java编译通过；静音两套H264夹具ffprobe/ffmpeg -an均exit0，均memcap2048，evidence/G-*.log。旧145个测试名称/断言均保留，含新增项共158；仅预先审核批准迁移两条fake-ip冲突DNS断言。独立bootstrap Node子测4/4通过，日志`evidence/G32-ui-green.log`。完整代码复审请求已写入`evidence/G32-code-review-request.md`，2026-12-05续接时独立核14XML及manifest全部大小/哈希匹配，145旧测试名称全部保留、新增13项；生产/测试无未提交diff、ios相对基线零diff。本轮不重复构建。固定产品HEAD `bc95a85c1c089e09df194860fa8defa4c21e71c9`，证据提交后送审核开发二完整复审，尚未取得通过结论。
4. 待办：审核通过HEAD新建干净release worktree，重跑全门禁、签同code31证书的非debug包，核验aapt2/zipalign/CRC/SHA256，再提交最终验包复审并交付。

## 边界
不改 ios/、不套用 evidence/B-review-r1/implementation.patch、不动 C 批遗留、不合 main、不云CI、不手机/模拟器；HTTP500现有“线路暂时不可用”不改；S20真机由Hark复测。本地夹具不等于真实Clash网络或S20验收。
