// 安卓 bootstrap 同步生成器：iOS AppBootstrap.js 是唯一正本，本脚本把安卓必须的差异补丁
// 打上去生成 android/app/src/phone/assets/app-bootstrap.js。以后同步 = 跑本脚本（无 --check 时写文件）。
// iOS 改了被补丁命中的区域时，对应 find 会找不到/不唯一并直接报错，提示人工更新补丁，不会静默漂移。
// --check：只比对不写文件，漂移时退出码 1（供测试在 CI/本地卡关）。
import { readFile, writeFile } from 'node:fs/promises';

const IOS_PATH = new URL('../ios/ZhuijuAI/AppBootstrap.js', import.meta.url);
const ANDROID_PATH = new URL('../android/app/src/phone/assets/app-bootstrap.js', import.meta.url);
const PATCHES = [
  {
    "name": "android-host-block",
    "find": "  window.__zhuijuIOSReady = true;",
    "replace": "  window.__zhuijuIOSReady = true;\n  var androidHost = window.__zhuijuAndroidHost === true;\n  var androidNativeActions = window.__zhuijuAndroidNativeActions || {};\n  function androidSupportsNativeAction(action) { return !androidHost || androidNativeActions[action] === true; }\n  if (androidHost && !androidSupportsNativeAction('downloadBatch')) {\n    var unsupportedStyle = document.createElement('style');\n    unsupportedStyle.textContent = '[data-pw-act=\"dl\"],#ppDownload,[data-ios-act=\"open-native-library\"],[data-ios-act=\"play-local\"],[data-ios-act=\"open-in-player\"]{display:none!important}';\n    (document.head || document.documentElement).appendChild(unsupportedStyle);\n  }"
  },
  {
    "name": "download-trigger-guard",
    "find": "    if (downloadTrigger) {\n      event.preventDefault();\n      event.stopImmediatePropagation();\n      closeMinePage();",
    "replace": "    if (downloadTrigger) {\n      event.preventDefault();\n      event.stopImmediatePropagation();\n      if (!androidSupportsNativeAction('downloadBatch')) { nativeDownloadUnavailable(); return; }\n      closeMinePage();"
  },
  {
    "name": "postnative-filter",
    "find": "  function postNative(payload) {\n    try {\n      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.iosPlayer) {",
    "replace": "  function nativeDownloadUnavailable() { hint('Android 版本暂不支持下载'); }\n  function postNative(payload) {\n    try {\n      if (androidHost && payload && !androidSupportsNativeAction(payload.action)) return;\n      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.iosPlayer) {"
  },
  {
    "name": "fullscreen-guard",
    "find": "  routeFullscreenToNativeVideo();\n  exposeNativeFullscreenState();",
    "replace": "  /* Android WebChromeClient owns fullscreen; retain this iOS-only video shim for WKWebView. */\n  if (!window.__zhuijuAndroidHost) {\n    routeFullscreenToNativeVideo();\n    exposeNativeFullscreenState();\n  }"
  },
  {
    "name": "relative-path-android",
    "find": "    var legacySuffix = '/Documents/' + DOWNLOADS_FOLDER + '/' + name;\n    if (text.length >= legacySuffix.length && text.slice(-legacySuffix.length) === legacySuffix) return relative;",
    "replace": "    var legacySuffix = '/Documents/' + DOWNLOADS_FOLDER + '/' + name;\n    var androidSuffix = '/files/' + DOWNLOADS_FOLDER + '/' + name;\n    if (text.length >= legacySuffix.length && text.slice(-legacySuffix.length) === legacySuffix) return relative;\n    if (text.length >= androidSuffix.length && text.slice(-androidSuffix.length) === androidSuffix) return relative;"
  },
  {
    // 旧安卓 HLS 包的绝对路径以 files/Downloads 收尾（正本只认相对写法与旧 iOS 容器写法）：整段包路径认，在 return '' 之前拦下。
    "name": "relative-hls-package-android",
    "find": "      var legacyHlsSuffix = '/Documents/' + hlsRelative;\n      if (text.length >= legacyHlsSuffix.length && text.slice(-legacyHlsSuffix.length) === legacyHlsSuffix) return hlsRelative;",
    "replace": "      var legacyHlsSuffix = '/Documents/' + hlsRelative;\n      if (text.length >= legacyHlsSuffix.length && text.slice(-legacyHlsSuffix.length) === legacyHlsSuffix) return hlsRelative;\n      var androidHlsSuffix = '/files/' + hlsRelative;\n      if (text.length >= androidHlsSuffix.length && text.slice(-androidHlsSuffix.length) === androidHlsSuffix) return hlsRelative;"
  },
  {
    "name": "heading-clone",
    "find": "    var heading = document.querySelector ? document.querySelector('.pw-title, .detail-info h1, .ph-title') : null;\n    if (heading && heading.textContent) title = String(heading.textContent).replace(/\\s*›\\s*$/, '').trim();",
    "replace": "    var heading = document.querySelector ? (document.querySelector('.pw-title') || document.querySelector('.detail-info h1') || document.querySelector('.ph-title')) : null;\n    if (heading && heading.textContent) {\n      var titleOnly = heading.cloneNode(true);\n      var metadata = titleOnly.querySelectorAll('.ph-subtitle, .pw-caret');\n      for (var h = 0; h < metadata.length; h++) metadata[h].remove();\n      title = String(titleOnly.textContent || '').replace(/\\s*›\\s*$/, '').trim();\n    }"
  },
  {
    "name": "paused-status",
    "find": "      if (status !== 'running' && status !== 'queued' && status !== 'failed') continue;",
    "replace": "      if (status !== 'running' && status !== 'queued' && status !== 'failed' && status !== 'paused') continue;"
  },
  {
    "name": "queue-control-buttons",
    "find": "      row.appendChild(inner);\n      var del = document.createElement('button');",
    "replace": "      row.appendChild(inner);\n      if (androidHost && status !== 'failed') {\n        var control = document.createElement('button');\n        control.type = 'button'; control.className = 'ip-dl-control';\n        control.textContent = status === 'running' ? '暂停' : '继续';\n        control.setAttribute('data-dl-command', status === 'running' ? 'pause' : 'resume');\n        control.setAttribute('data-dl-task', String(task.id)); inner.appendChild(control);\n      } else if (androidHost && status === 'failed') {\n        var retry = document.createElement('button');\n        retry.type = 'button'; retry.className = 'ip-dl-control'; retry.textContent = '重试';\n        retry.setAttribute('data-dl-command', 'retry'); retry.setAttribute('data-dl-task', String(task.id)); inner.appendChild(retry);\n      }\n      var del = document.createElement('button');"
  },
  {
    "name": "startbatch-android-path",
    "find": "  function startBatch(nodes) {\n    if (!nodes || !nodes.length) { announce('先选几集再下载'); return Promise.resolve(0); }\n    var meta = showMeta();\n    var id = String(meta.id || meta.title || '');\n    var line = currentLine();\n    var total = epNodes().length || Number(meta.total) || 0;\n    rememberBatchShow({ id: id, title: meta.title, cover: meta.cover, total: total });",
    "replace": "  function startBatch(nodes) {\n    if (androidHost && !androidSupportsNativeAction('downloadBatch')) { nativeDownloadUnavailable(); return Promise.resolve(0); }\n    if (!nodes || !nodes.length) { announce('先选几集再下载'); return Promise.resolve(0); }\n    var meta = showMeta();\n    var id = String(meta.id || meta.title || '');\n    var line = currentLine();\n    var total = epNodes().length || Number(meta.total) || 0;\n    if (androidHost) {\n      // Native resolver is the single authority. Web preflight failures must persist as failed tasks too.\n      var requests = [];\n      for (var a = 0; a < nodes.length; a++) {\n        var nativeKey = epKeyOf(nodes[a]);\n        if (!nativeKey) continue;\n        clearDeletedEpisode(id, nativeKey);\n        requests.push({epKey:nativeKey,epLabel:epLabelOf(nodes[a]) || ('第' + nativeKey + '集'),line:line});\n      }\n      if (!requests.length) return Promise.resolve(0);\n            for (var o = 0; o < requests.length; o++) { var pendingTask = null; for (var w = 0; w < queueTasks.length; w++) { if (String(queueTasks[w].showId || '') === String(id) && String(queueTasks[w].epKey) === String(requests[o].epKey)) { pendingTask = queueTasks[w]; break; } } if (!pendingTask) { pendingTask = {id: 'dl-' + (id || 'ep') + '-' + requests[o].epKey + '-pending-' + o, showId: id, epKey: requests[o].epKey}; queueTasks.push(pendingTask); } pendingTask.pending = true; pendingTask.pendingAt = Date.now(); pendingTask.status = 'queued'; pendingTask.epLabel = requests[o].epLabel; pendingTask.title = String(meta.title || ''); pendingTask.name = safeName(String(meta.title || '未命名') + ' ' + requests[o].epLabel) + '.mp4'; pendingTask.received = 0; pendingTask.total = 0; pendingTask.path = ''; pendingTask.size = 0; pendingTask.reason = ''; } saveQueue(); renderDownloadLibrary(); syncDownloadPage();\n      postNative({action:'downloadBatch',show:{id:id,title:meta.title || '',cover:meta.cover || '',total:total},items:requests});\n      announce('正在向本站核验所选剧集…');\n      return Promise.resolve(requests.length);\n    }\n    rememberBatchShow({ id: id, title: meta.title, cover: meta.cover, total: total });"
  },
  {
    "name": "optimistic-skip-android",
    "find": "      if (!pendingKey || isDeletedEpisode(id, pendingKey)) continue;",
    "replace": "      if (androidHost || !pendingKey || isDeletedEpisode(id, pendingKey)) continue;"
  },
  {
    "name": "items-line-field",
    "find": "          referer: window.location.origin,\n          name:",
    "replace": "          referer: window.location.origin,\n          line: line,\n          name:"
  },
  {
    "name": "announce-variants",
    "find": "      announce('已加入下载队列：' + items.length + ' 集'\n        + (skipped.length ? '，跳过 ' + skipped.length + ' 集（' + skipped[0] + '）' : '')\n        + '；同时最多下 2 集');",
    "replace": "      if (!androidHost) announce('已加入下载队列：' + items.length + ' 集'\n        + (skipped.length ? '，跳过 ' + skipped.length + ' 集（' + skipped[0] + '）' : '')\n        + '；同时最多下 2 集');\n      else announce('正在向本站核验所选剧集…');"
  },
  {
    "name": "failed-noid-announce",
    "find": "    if (!downloadState.id || payload.id !== downloadState.id) {",
    "replace": "    if (!downloadState.id || payload.id !== downloadState.id) {\n      if ((event === 'failed' || event === 'cancelled') && !payload.id) {\n        announce(String(payload.reason || (event === 'cancelled' ? '下载已取消' : '下载失败')));\n        renderMinePageIfOpen();\n        return;\n      }"
  },
  {
    "name": "open-downloads-hook",
    "find": "  window.__zhuijuDownloads = function (kind, tasks) {",
    "replace": "  window.__zhuijuOpenDownloads = function () { openMinePage(); };\n\n  window.__zhuijuDownloads = function (kind, tasks) {"
  },
  {
    "name": "snapshot-record-downloaded",
    "find": "    queueTasks = mergeSnapshotTasks(tasks);\n    saveQueue();",
    "replace": "    queueTasks = mergeSnapshotTasks(tasks);\n    if (androidHost) {\n      for (var i = 0; i < queueTasks.length; i++) {\n        var task = queueTasks[i];\n        if (task.status === 'done' && task.path) recordDownloaded({\n          id: task.id, path: task.path, name: task.name || '', size: Number(task.size) || Number(task.received) || 0\n        }, {\n          id: task.showId, title: task.title, cover: task.cover || '', total: Number(task.showTotal) || 0,\n          epKey: task.epKey, epLabel: task.epLabel\n        });\n      }\n    }\n    saveQueue();"
  },
  {
    "name": "failed-retry-control",
    "find": "      if (existing && (existing.status === 'queued' || existing.status === 'running')) return true;\n      startBatch([nodes[i]]);",
    "replace": "      if (existing && (existing.status === 'queued' || existing.status === 'running')) return true;\n      if (androidHost && existing && existing.status === 'failed') {\n        postNative({action:'downloadControl',id:String(existing.id),command:'retry'});\n        return true;\n      }\n      startBatch([nodes[i]]);"
  },
  {
    "name": "queue-control-handler",
    "find": "  function handleAppClick(target, event) {",
    "replace": "  function handleAppClick(target, event) {\n    var queueControl = target.closest && target.closest('[data-dl-command]');\n    if (queueControl) {\n      event.preventDefault(); event.stopImmediatePropagation();\n      if (androidHost) postNative({ action: 'downloadControl', id: queueControl.getAttribute('data-dl-task'), command: queueControl.getAttribute('data-dl-command') });\n      return true;\n    }"
  },
  {
    "name": "act-guard-native-library",
    "find": "    if (act === 'open-native-library') {",
    "replace": "    if (act === 'open-native-library' && androidSupportsNativeAction('myDownloads')) {"
  },
  {
    "name": "act-guard-play-local",
    "find": "    if (act === 'play-local') {",
    "replace": "    if (act === 'play-local' && androidSupportsNativeAction('playLocal')) {"
  },
  {
    "name": "act-guard-open-in-player",
    "find": "    if (act === 'open-in-player') {",
    "replace": "    if (act === 'open-in-player' && androidSupportsNativeAction('openInOtherPlayer')) {"
  },
  {
    "name": "handle-back-tail",
    "find": "  setTimeout(function () { postNative({ action: 'downloadSync' }); }, 800);\n\n  if (document.readyState === 'loading') {",
    "replace": "  setTimeout(function () { postNative({ action: 'downloadSync' }); }, 800);\n\n  window.__zhuijuHandleBack = function () {\n    if (settingsSheet && !settingsSheet.hidden) {\n      closeSettingsSheet();\n      return true;\n    }\n    var mine = document.getElementById('iosMinePage');\n    if (mine && !mine.hidden) {\n      var returnToDownloads = !!mine.__iosReturnToDownloads;\n      closeMinePage();\n      if (returnToDownloads) openDownloadPage();\n      return true;\n    }\n    var downloads = document.getElementById('iosDlPage');\n    if (downloads && !downloads.hidden) {\n      closeDownloadPage();\n      return true;\n    }\n    return false;\n  };\n\n  if (document.readyState === 'loading') {"
  }
];

function applyPatches(source) {
  let out = source;
  for (const patch of PATCHES) {
    const count = out.split(patch.find).length - 1;
    if (count !== 1) throw new Error(`patch ${patch.name}: expected exactly 1 anchor, found ${count} (iOS source drifted; update this patch)`);
    out = out.replace(patch.find, patch.replace);
  }
  return out;
}

const iosRaw = await readFile(IOS_PATH, 'utf8');
const eol = iosRaw.includes('\r\n') ? '\r\n' : '\n';
const generated = applyPatches(iosRaw.replace(/\r\n/g, '\n')).split('\n').join(eol);
if (process.argv.includes('--check')) {
  const current = await readFile(ANDROID_PATH, 'utf8');
  if (current !== generated) {
    const a = current.split('\n'), b = generated.split('\n');
    let at = 0; while (at < Math.min(a.length, b.length) && a[at] === b[at]) at++;
    console.error(`android bootstrap drifted from iOS at android line ${at + 1}:`);
    console.error('  current: ' + (a[at] ?? '<EOF>'));
    console.error('  expected:' + (b[at] ?? '<EOF>'));
    console.error('run: node scripts/sync-android-bootstrap.mjs');
    process.exit(1);
  }
  console.log('android bootstrap in sync with iOS (+ ' + PATCHES.length + ' android patches)');
} else {
  await writeFile(ANDROID_PATH, generated);
  console.log('wrote android bootstrap from iOS + ' + PATCHES.length + ' android patches');
}
