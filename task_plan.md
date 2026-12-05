# build32 下载真机返修计划

基线 0f90ae4，分支 fix/android-download-b32；唯一交付 0.1.21/code32 同证书、不可调试 APK。

## 范围与设计
- 公网 HTTPS 域名经 DNS 解析到 Clash fake-ip 198.18.0.0/15 时允许实际连接；URL 域名校验先执行，直接 IP URL 仍拒绝。仅对该精确网段例外，不放行私网、回环、链路本地、其他保留段。旧 publicAddress 保留原始拒绝策略，生产 DNS 增加有明确域名上下文的入口，旧拒绝用例保留且测试生产入口仍拒其他地址。若最终需要迁移旧断言，先交审核确认。
- validateResolution 每个拒绝路径记录固定原因码（不带返回内容、URL 查询参数、Cookie）。保留 showId/idx/verified/kind/URL 严格匹配。现有页面与 API 源码均使用 0 基 idx；补 0 基成功/不匹配拒绝测试，不猜测 +/-1。
- 检查下载网格从原生 failed 快照到状态文字及重试派发；片名读取排除 .ph-subtitle，保留合法片名中的年份，不用泛化正则删除年份。
- 每项先业务红测再修；旧测试、旧断言不删不跳不弱化。版本契约更新至 0.1.21/code32 单列提交并登记 android/REGRESSIONS.md。

## 阶段
1. 进行中：读取边界、定位根因、添加并运行复现测试（memcap2048），单独提交红测。
2. 待办：最小实现并跑定向绿测，提交修复与版本记录。
3. 待办：Phone 全量、lint、TV 编译、静音解码均 memcap2048，evidence/G32-*.log；固定审核开发二，503 备用审核开发。
4. 待办：从审核通过 HEAD 新建干净 release worktree，重跑全门禁、签名打包、验签证书与 code31 一致、aapt2/zipalign/CRC/SHA256，最终验包复核并交付。

## 边界
不改 ios/、不套用 evidence/B-review-r1/implementation.patch、不动 C 批遗留、不合 main、不云CI、不手机/模拟器；HTTP500现有“线路暂时不可用”不改；S20真机由Hark复测。本地夹具不等于真实Clash网络或S20验收。
