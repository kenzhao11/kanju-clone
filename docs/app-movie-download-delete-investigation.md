# 已下载条目删除后 MP4 残留的原因

## 现象

在 Phone App「我的下载」删除一条已完成记录后，片库条目消失，但 `files/Downloads` 中对应 MP4 仍存在；再次请求该集时，队列会把同目标已有文件按完成文件处理。0.1.36 上剧集和电影都能复现。

## 原因

WebView 的 `deleteDownloaded()` 在 `android/app/src/phone/assets/app-bootstrap.js:1069-1094` 先写删除墓碑、从网页下载库移除记录并重绘界面，随后才发送原生 `deleteDownload`。对应的 SQLite 下载记录不会因这次 `writeStore(LIBRARY_STORE, ...)` 一并删除。

原生 Service 在 `android/app/src/phone/java/org/dpdns/zhuiju/PhoneDownloadService.java:26-37` 接到动作后调用 Worker 删除，再发 `deleteResult`。Worker `PhoneDownloadWorker.java:183-189` 以 `showId+epKey` 找 SQLite 任务，取任务内可信路径，取消活动任务后调用 `deleteStoredTaskFiles()`，只有文件删除成功才执行 `queue.delete(actualId)`。文件清理路径在 Worker 138-180 行，`privateTarget()` 将目标限制到应用私有 `files/Downloads`，`deletePrivateTree()` 最后在 160 行调用 `target.delete()`。

下载内容和任务元数据是两个持久化对象，网页片库、原生队列分别保存状态。因此，只要原生 delete 请求没到达 Service、任务匹配失败、路径映射/安全检查拒绝目标，或底层文件删除失败，就会留下 MP4；若同时页面先删掉的片库行没有被失败回执恢复，用户看到的就是“条目已删除、文件还在”。WebView 对应恢复逻辑在 `app-bootstrap.js:2204-2217`，但依赖收到 `deleteResult`。

重下时 `PhoneDownloadWorker.java:115` 将临时文件 rename 到计算出的 `completed` 目标；现有同目标文件可能令 rename 失败或在上层恢复/既有任务逻辑中被沿用。单靠静态代码不能判定复现时属于上述哪一个删除失败分支，需在设备记录 WebView 发出的 id/showId/epKey、SQLite 的真实 id/path、`privateTarget()` 解析路径、`target.delete()` 结果及 Service 回传的 `deleteResult`。

本次只分析调用链并记录原因，没有修改删除实现或测试。

## S20 ??????

???????????????????????????????

- logcat tag?PhoneBridge?????????PhoneDownloadService?????? private download deletion failed??ApuDownload????????????? WebView ? deleteDownload ??? deleteResult ???? id?showId?epKey?path?ok?reason?
- SQLite????? phone-downloads.db?? phone_downloads?????????? id?show_id?ep_key?status?path?generation??????? ID ????? ID?
- ????? files/Downloads ???? path ??????? id.part?id.part.meta?.hls-id.partial?? privateTarget() ?????????????exists/length/mtime?target.delete() ????MP4 ?????? ID?
- Service??? worker.delete() ??? org.dpdns.zhuiju.DOWNLOAD_EVENT ??? deleteResult task???????? SQLite ???????????????
- ????? findByEpisode(showId, epKey) ?????? done ???????????????????????????????????? URL??????????

## S20 设备取证清单

复现删除后残留并再次下载时，记录安装版本及文件大小和修改时间。

- logcat tag：PhoneBridge（删除动作拒绝）、PhoneDownloadService（启动失败或 private download deletion failed）、ApuDownload（传输阶段失败）。同步记录 WebView 的 deleteDownload 请求及 deleteResult 回执中的 id、showId、epKey、path、ok、reason。
- SQLite：应用私有 phone-downloads.db，表 phone_downloads。操作前后读取目标行 id、show_id、ep_key、status、path、generation，核实页面任务 ID 与队列实际 ID。
- 文件：核验 files/Downloads 下数据库 path 对应文件，以及 id.part、id.part.meta、.hls-id.partial。按 privateTarget() 规则记录解析后的绝对路径、exists/length/mtime、target.delete() 返回值。MP4 名称不是任务 ID。
- Service：记录 worker.delete() 结果与 org.dpdns.zhuiju.DOWNLOAD_EVENT 广播的 deleteResult task。确认成功回执时 SQLite 行、完成文件和临时文件都消失。
- 重下：记录 findByEpisode(showId, epKey) 命中项和最终 done 路径、文件时间，判定是否沿用旧队列行或已有文件。只记录标识和状态，不采集 URL、请求头或媒体内容。
