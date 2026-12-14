# build32 旧 fake-ip 拒绝断言迁移审批（仅先审此项）

Ken 2026-12-05 13:59要求合法HTTPS公网域名解析到198.18.0.0/15允许下载；内网/回环/链路本地/localhost/IP字面量（含直接fake-ip URL）仍拒绝。若存在专门拒绝198.18的旧断言，须说明并先交审核确认后再改。

工作树 C:/Users/kenzh/Documents/worktrees/kanju-android-b32，分支fix/android-download-b32；基线0f90ae4，新红测提交785b3de。

旧断言位置：android/app/src/testPhone/java/org/dpdns/zhuiju/PhoneCdnDownloadTest.java，reservedDnsCidrsRejectTheirFirstAndLastAddresses 的列表末尾198.18.0.0、198.19.255.255，传入URL为https://lf1.wikjdd.cn/...，当前要求必拒。这两项是对旧保留网段策略的断言，与Ken新fake-ip域名DNS兼容要求直接冲突。

申请的最小迁移：只将这两个IP从旧拒绝列表移到明确允许fake-ip的新增测试（包括首/末和198.18.0.1等内部点），其余8个旧保留段边界和所有私网/回环/链路本地/非HTTPS/localhost/IP URL断言原样保留。新增测试额外明确198.18和198.19直接URL拒绝、非HTTPS域名解析到fake-ip仍拒。生产仍先DownloadAddressPolicy.host(url)，只移除准确198.18/15 DNS返回值拒绝项，保留198.51.100/24以及相邻公网测试；不添加任意私网放行、不改TLS主机校验、不重写目的URL。

已确认红测：PhoneBuild32Test.java（通过真实Phone Gradle Robolectric入口memcap2048运行）13项，10项业务失败，3项通过，无编译失败；evidence/build31-G32-red-valid.log及G32-red-results/XML，Node实际Android发版bootstrap函数行为子测4项中3项失败、1项状态映射通过，G32-ui-red.log。首次编译错误日志单独保留，不计业务红测。

另两类根因及未提交修复：validateResolution原所有失败return null无原因码，已添加固定码；页面先Web fetch再Native resolve，Web失败不入SQLite所以仍“未下载”，点击已有failed又enqueue返回旧记录，已将Android初始请求直接交Native验证并持久化failed，已有failed点格派发retry。片名.ph-title.textContent包含.ph-subtitle年份地区，已克隆标题节点移除元数据（不按年份正则删片名）。当前生产fake-ip尚未改、旧断言尚未改；定向日志build31-G32-diagnostics-ui-green.log实际12项11通过，因http*误含httpsFakeIp方法仍有1项预期未修fake-ip失败，不当作全绿。

请只读确认是否认可这两个旧断言按新需求迁移。无需现在全量代码审核，不构建/测试/改文件/CI/设备。认可后我再改fake-ip生产策略与这两个断言并全量验证，然后送完整代码复审，最终新干净release门禁/签0.1.21/code32。禁ios/main/云CI/手机/模拟器；服务端500文案保持。
