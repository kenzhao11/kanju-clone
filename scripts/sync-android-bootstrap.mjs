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
    "find": "      if (status !== 'running' && status !== 'resolving' && status !== 'queued' && status !== 'failed') continue;",
    "replace": "      if (status !== 'running' && status !== 'resolving' && status !== 'queued' && status !== 'failed' && status !== 'paused') continue;"
  },
  {
    "name": "queue-control-buttons",
    "find": "      row.appendChild(inner);\n      var del = document.createElement('button');",
    "replace": "      row.appendChild(inner);\n      if (androidHost && status !== 'failed') {\n        var control = document.createElement('button');\n        control.type = 'button'; control.className = 'ip-dl-control';\n        control.textContent = status === 'running' ? '暂停' : '继续';\n        control.setAttribute('data-dl-command', status === 'running' ? 'pause' : 'resume');\n        control.setAttribute('data-dl-task', String(task.id)); inner.appendChild(control);\n      } else if (androidHost && status === 'failed') {\n        var retry = document.createElement('button');\n        retry.type = 'button'; retry.className = 'ip-dl-control'; retry.textContent = '重试';\n        retry.setAttribute('data-dl-command', 'retry'); retry.setAttribute('data-dl-task', String(task.id)); inner.appendChild(retry);\n      }\n      var del = document.createElement('button');"
  },
  {
    "name": "startbatch-android-path",
    "find": "  function startBatch(nodes) {\n    if (!nodes || !nodes.length) { announce('先选几集再下载'); return Promise.resolve(0); }\n    syncNowPlaying();\n    var meta = showMeta();\n    var id = String(meta.id || meta.title || '');\n    var line = currentLine();\n    var total = epNodes().length || Number(meta.total) || 0;\n    rememberBatchShow({ id: id, title: meta.title, cover: meta.cover, total: total });",
    "replace": "  function startBatch(nodes) {\n    if (androidHost && !androidSupportsNativeAction('downloadBatch')) { nativeDownloadUnavailable(); return Promise.resolve(0); }\n    if (!nodes || !nodes.length) { announce('先选几集再下载'); return Promise.resolve(0); }\n    var meta = showMeta();\n    var id = String(meta.id || meta.title || '');\n    var line = currentLine();\n    var total = epNodes().length || Number(meta.total) || 0;\n    if (androidHost) {\n      // Native resolver is the single authority. Web preflight failures must persist as failed tasks too.\n      var requests = [];\n      for (var a = 0; a < nodes.length; a++) {\n        var nativeKey = epKeyOf(nodes[a]);\n        if (!nativeKey) continue;\n        clearDeletedEpisode(id, nativeKey);\n        requests.push({epKey:nativeKey,epLabel:epLabelOf(nodes[a]) || ('第' + nativeKey + '集'),line:line});\n      }\n      if (!requests.length) return Promise.resolve(0);\n            for (var o = 0; o < requests.length; o++) { var pendingTask = null; for (var w = 0; w < queueTasks.length; w++) { if (String(queueTasks[w].showId || '') === String(id) && String(queueTasks[w].epKey) === String(requests[o].epKey)) { pendingTask = queueTasks[w]; break; } } if (!pendingTask) { pendingTask = {id: 'dl-' + (id || 'ep') + '-' + requests[o].epKey + '-pending-' + o, showId: id, epKey: requests[o].epKey}; queueTasks.push(pendingTask); } pendingTask.pending = true; pendingTask.pendingAt = Date.now(); pendingTask.status = 'queued'; pendingTask.epLabel = requests[o].epLabel; pendingTask.title = String(meta.title || ''); pendingTask.name = safeName(String(meta.title || '未命名') + ' ' + requests[o].epLabel) + '.mp4'; pendingTask.received = 0; pendingTask.total = 0; pendingTask.path = ''; pendingTask.size = 0; pendingTask.reason = ''; } saveQueue(); renderDownloadLibrary(); syncDownloadPage();\n      /* 新版网页提供统一解析入口时：和 iOS 一样先走 resolveDownloadEpisode（当前集复用正在播地址、其它集走网页线路过滤/排序），再把解析好的地址交给原生；旧网页没有入口就保持原生自行解析。 */\n      if (typeof window !== 'undefined' && typeof window.__zhuijuDownloadSource === 'function') {\n        announce('正在解析所选剧集…');\n        return Promise.all(requests.map(function (request) {\n          return resolveDownloadEpisode(id, request.epKey, request.line).then(function (result) { return { request: request, result: result }; });\n        })).then(function (rows) {\n          var items = [];\n          for (var i = 0; i < rows.length; i++) {\n            var request = rows[i].request, result = rows[i].result;\n            if (!result || !result.url) {\n              for (var f = 0; f < queueTasks.length; f++) {\n                if (queueTasks[f] && String(queueTasks[f].showId || '') === String(id) && String(queueTasks[f].epKey) === String(request.epKey)) { queueTasks[f].status = 'failed'; queueTasks[f].reason = (result && result.reason) || '片源解析失败'; break; }\n              }\n              continue;\n            }\n            items.push({ id: 'dl-' + (id || 'ep') + '-' + request.epKey + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8), showId: id, epKey: request.epKey, epLabel: request.epLabel, title: meta.title || '', url: result.url, kind: result.kind || 'mp4', verified: result.verified === true ? '1' : '', referer: window.location.origin, line: result.line || request.line || '', lineLabel: result.lineLabel || '', resolvedAt: String(Math.round(Date.now() / 1000)), name: safeName(String(meta.title || '未命名') + ' ' + request.epLabel) + (result.kind === 'hls' ? '.mp4' : extensionOf(result.url)) });\n          }\n          saveQueue(); renderDownloadLibrary(); syncDownloadPage();\n          if (items.length) postNative({ action: 'downloadBatch', show: { id: id, title: meta.title || '', cover: meta.cover || '', total: total }, items: items });\n          announce(items.length ? ('已加入下载队列：' + items.length + ' 集') : '这些集都没有可下载的片源');\n          return items.length;\n        });\n      }\n      postNative({action:'downloadBatch',show:{id:id,title:meta.title || '',cover:meta.cover || '',total:total},items:requests});\n      announce('正在向本站核验所选剧集…');\n      return Promise.resolve(requests.length);\n    }\n    rememberBatchShow({ id: id, title: meta.title, cover: meta.cover, total: total });"
  },
  {
    "name": "optimistic-skip-android",
    "find": "      if (!pendingKey || isDeletedEpisode(id, pendingKey)) continue;",
    "replace": "      if (androidHost || !pendingKey || isDeletedEpisode(id, pendingKey)) continue;"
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
    "name": "android-merge-native-download-snapshot",
    "find": "  window.__zhuijuDownloads = function (kind, tasks) {",
    "replace": "  function mergeSnapshotTasks(tasks) {\n    var merged = [];\n    var doneEpisodes = {};\n    var nativeEpisodes = {};\n    for (var i = 0; i < tasks.length; i++) {\n      var item = tasks[i];\n      if (item && item.status === 'done' && item.path) doneEpisodes[String(item.showId || '') + '|' + String(item.epKey || '')] = true;\n    }\n    for (var j = 0; j < tasks.length; j++) {\n      var task = tasks[j];\n      if (!task || !task.id || isDeletedEpisode(task.showId, task.epKey)) continue;\n      var key = String(task.showId || '') + '|' + String(task.epKey || '');\n      if (doneEpisodes[key] && task.status !== 'done') continue;\n      merged.push(task);\n      nativeEpisodes[key] = true;\n    }\n    var now = Date.now();\n    for (var k = 0; k < queueTasks.length; k++) {\n      var pending = queueTasks[k];\n      if (!pending || pending.pending !== true || !pending.showId || pending.epKey === undefined || pending.epKey === null) continue;\n      if (now - Number(pending.pendingAt || 0) > 5 * 60 * 1000) continue;\n      var pkey = String(pending.showId) + '|' + String(pending.epKey);\n      if (!nativeEpisodes[pkey] && !doneEpisodes[pkey] && !isDeletedEpisode(pending.showId, pending.epKey)) merged.push(pending);\n    }\n    return merged;\n  }\n\n  window.__zhuijuDownloads = function (kind, tasks) {"
  },
  {
    "name": "android-download-cell-label-fit",
    "find": "      '.ios-page .ip-cell .ip-cell-state{font-size:9px;font-weight:600;color:rgba(232,241,245,.62)}',",
    "replace": "      '.ios-page .ip-cell .ip-cell-state{font-size:9px;font-weight:600;color:rgba(232,241,245,.62)}',\n      '.ios-page .ip-cell{min-width:0;overflow:hidden}',\n      '.ios-page .ip-cell > span:first-child{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',"
  },
  {
    "name": "android-download-grid-long-label",
    "find": "      '.ios-page .ip-cell .ip-cell-state{font-size:9px;font-weight:600;color:rgba(232,241,245,.62)}',",
    "replace": "      '.ios-page .ip-cell .ip-cell-state{font-size:9px;font-weight:600;color:rgba(232,241,245,.62)}',\n      '.ios-page #iosDlGrid6.ip-grid-long{grid-template-columns:repeat(3,minmax(0,1fr))}',\n      '.ios-page #iosDlGrid6.ip-grid-long .ip-cell > span:first-child{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;white-space:normal;overflow:hidden;line-height:1.2;max-height:2.4em}',"
  },
  {
    "name": "android-download-grid-long-toggle",
    "find": "    var nodes = isMovieDownload() ? movieDownloadNodes() : epNodes();\n    var showId = dlShowId();",
    "replace": "    var nodes = isMovieDownload() ? movieDownloadNodes() : epNodes();\n    var hasLongLabel = false;\n    for (var styleIndex = 0; styleIndex < nodes.length; styleIndex++) {\n      var styleKey = epKeyOf(nodes[styleIndex]);\n      var styleLabel = epLabelOf(nodes[styleIndex]) || ('第' + styleKey + '集');\n      if (!/^第\\d+集$/.test(styleLabel)) { hasLongLabel = true; break; }\n    }\n    if (grid.classList) { if (hasLongLabel) grid.classList.add('ip-grid-long'); else grid.classList.remove('ip-grid-long'); }\n    var showId = dlShowId();"
  },
  {
    "name": "snapshot-record-downloaded",
    "find": "    queueTasks = tasks.filter(function (task) {\n      return task && !isDeletedEpisode(task.showId, task.epKey);\n    });\n    saveQueue();",
    "replace": "    queueTasks = mergeSnapshotTasks(tasks);\n    if (androidHost) {\n      for (var i = 0; i < queueTasks.length; i++) {\n        var task = queueTasks[i];\n        if (task.status === 'done' && task.path && task.fileMissing !== true) recordDownloaded({\n          id: task.id, path: task.path, name: task.name || '', size: Number(task.size) || Number(task.received) || 0\n        }, {\n          id: task.showId, title: task.title, cover: task.cover || '', total: Number(task.showTotal) || 0,\n          epKey: task.epKey, epLabel: task.epLabel\n        });\n      }\n    }\n    saveQueue();"
  },
  {
    "name": "failed-retry-control",
    "find": "      if (existing && (existing.status === 'queued' || existing.status === 'running' || existing.status === 'resolving')) return true;\n      startBatch([nodes[i]]);",
    "replace": "      if (existing && (existing.status === 'queued' || existing.status === 'running' || existing.status === 'resolving')) return true;\n      if (androidHost && existing && existing.status === 'failed') {\n        postNative({action:'downloadControl',id:String(existing.id),command:'retry'});\n        return true;\n      }\n      startBatch([nodes[i]]);"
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
  },
  {
    "name": "mine-tab-cast-android",
    "find": "  if (document.readyState === 'loading') {\n    document.addEventListener('DOMContentLoaded', prepareLayout, { once: true });\n  } else {\n    prepareLayout();\n  }",
    "replace": "  function androidRemoveNode(node) {\n    if (!node) return;\n    try { if (node.remove) { node.remove(); return; } } catch (error) {}\n    if (node.parentNode && node.parentNode.removeChild) node.parentNode.removeChild(node);\n  }\n  function androidRemoveDanmaku() {\n    var ids = ['btnDm', 'btnDmSet', 'dmText', 'dmSend', 'plDm'];\n    for (var i = 0; i < ids.length; i++) androidRemoveNode(document.getElementById(ids[i]));\n    if (document.querySelectorAll) {\n      var layers = document.querySelectorAll('.dm-input, .dm-layer, .danmaku-layer, .dm-list');\n      for (var j = 0; j < layers.length; j++) androidRemoveNode(layers[j]);\n    }\n    try { localStorage.setItem('kj-dm', '0'); } catch (error) {}\n  }\n  function androidStartCast() {\n    if (!androidHost || !androidSupportsNativeAction('castOnline')) { announce('\u8fd9\u4e2a\u7248\u672c\u6682\u4e0d\u652f\u6301\u6295\u5c4f'); return; }\n    var meta = showMeta();\n    var node = currentEpNode();\n    var epKey = node ? epKeyOf(node) : '';\n    if (!epKey) { announce('\u5148\u9009\u4e00\u96c6\u518d\u6295\u5c4f'); return; }\n    var video = document.getElementById('video');\n    var positionMs = video ? Math.round((video.currentTime || 0) * 1000) : 0;\n    var episodes = [];\n    var nodes = epNodes();\n    for (var k = 0; k < nodes.length; k++) episodes.push({ epKey: epKeyOf(nodes[k]), epLabel: epLabelOf(nodes[k]) });\n    var title = String(meta.title || '');\n    var epLabel = node ? epLabelOf(node) : '';\n    var line = currentLine();\n    var sendCast = function (url, kind) {\n      postNative({ action: 'castOnline', showId: String(meta.id || ''), title: title, epKey: String(epKey), epLabel: epLabel, line: line, url: url, kind: kind, positionMs: positionMs, episodes: episodes });\n    };\n    var direct = video ? String(video.currentSrc || video.src || '') : '';\n    if (direct && direct.indexOf('blob:') !== 0 && /^https?:\\/\\//.test(direct)) {\n      sendCast(direct, /\\.m3u8([?#]|$)/i.test(direct) ? 'hls' : 'mp4');\n      return;\n    }\n    announce('\u6b63\u5728\u51c6\u5907\u6295\u5c4f\u5730\u5740\u2026');\n    resolveEpisodeUrl(String(meta.id || ''), epKey, line).then(function (result) {\n      if (!result || !result.url) { announce(result && result.reason ? result.reason : '\u8fd9\u4e00\u96c6\u6ca1\u6709\u53ef\u6295\u5c4f\u7684\u5730\u5740\uff0c\u8bf7\u6362\u4e00\u6761\u7ebf\u8def\u6216\u7a0d\u540e\u518d\u8bd5'); return; }\n      sendCast(result.url, result.kind === 'hls' ? 'hls' : 'mp4');\n    }).catch(function () { announce('\u8fd9\u4e00\u96c6\u6ca1\u6709\u53ef\u6295\u5c4f\u7684\u5730\u5740\uff0c\u8bf7\u6362\u4e00\u6761\u7ebf\u8def\u6216\u7a0d\u540e\u518d\u8bd5'); });\n  }\n  window.__zhuijuCastResume = function (epKey, positionMs) {\n    var apply = function () {\n      var v = document.getElementById('video');\n      if (!v) return;\n      try { v.currentTime = Math.max(0, Number(positionMs || 0)) / 1000; } catch (error) {}\n      try { v.play(); } catch (error) {}\n    };\n    var nodes = epNodes();\n    var target = null;\n    for (var i = 0; i < nodes.length; i++) if (String(epKeyOf(nodes[i])) === String(epKey)) { target = nodes[i]; break; }\n    var alreadyOn = target && String(target.className || '').split(' ').indexOf('on') >= 0;\n    if (target && !alreadyOn && typeof target.click === 'function') {\n      target.click();\n      setTimeout(apply, 900);\n      setTimeout(apply, 2000);\n    } else {\n      apply();\n    }\n  };\n  function androidSyncLibraryFromNativeQueue() {\n    if (!androidHost || typeof queueTasks === 'undefined' || !queueTasks) return;\n    for (var i = 0; i < queueTasks.length; i++) {\n      var task = queueTasks[i];\n      if (!task || task.status !== 'done' || !task.path) continue;\n      recordDownloaded({ id: task.id, path: task.path, name: task.name || '', size: Number(task.size) || Number(task.received) || 0 },\n        { id: task.showId, title: task.title, cover: task.cover || '', total: Number(task.showTotal) || 0, epKey: task.epKey, epLabel: task.epLabel });\n    }\n  }\n  function androidApplyMineTabAndCast() {\n    if (!androidHost) return;\n    androidSyncLibraryFromNativeQueue();\n    var dmBtn = document.getElementById('btnDmSet') || document.getElementById('btnDm');\n    var dmParent = dmBtn ? dmBtn.parentNode : null;\n    androidRemoveDanmaku();\n    if (dmParent && !document.getElementById('androidCastBtn')) {\n      var castBtn = document.createElement('button');\n      castBtn.type = 'button';\n      castBtn.className = 'dm-icon';\n      castBtn.id = 'androidCastBtn';\n      castBtn.textContent = '\u6295\u5c4f';\n      castBtn.setAttribute('aria-label', '\u6295\u5c4f\u5230\u7535\u89c6');\n      castBtn.setAttribute('title', '\u6295\u5c4f\u5230\u7535\u89c6');\n      castBtn.setAttribute('data-android-cast-btn', '1');\n      castBtn.addEventListener('click', function (event) {\n        event.preventDefault();\n        event.stopImmediatePropagation();\n        androidStartCast();\n      });\n      dmParent.appendChild(castBtn);\n    }\n    if (document.querySelectorAll) {\n      var olds = document.querySelectorAll('[data-pw-act=\"cast\"], [data-pw-tab=\"cast\"]');\n      for (var o = 0; o < olds.length; o++) { olds[o].style.display = 'none'; olds[o].hidden = true; }\n      var pane = document.getElementById('pwCast');\n      if (pane) { pane.style.display = 'none'; pane.hidden = true; }\n    }\n    if (document.querySelector) {\n      var sbLinks = document.querySelector('.sb-links') || document.querySelector('#drawer') || document.querySelector('.drawer');\n      if (sbLinks && !sbLinks.__androidPlaylistsAdded) {\n        var exists = false;\n        try { exists = String(sbLinks.innerHTML || '').indexOf('/playlists/') >= 0; } catch (error) {}\n        if (!exists) {\n          var link = document.createElement('a');\n          link.className = 'sb-link android-playlists-link';\n          link.setAttribute('href', '/playlists/');\n          var linkText = document.createElement('span');\n          linkText.textContent = '\u7247\u5355';\n          link.appendChild(linkText);\n          sbLinks.appendChild(link);\n          sbLinks.__androidPlaylistsAdded = true;\n        }\n      }\n    }\n    if (document.querySelectorAll) {\n      var tabs = document.querySelectorAll('.tabbar .tab');\n      for (var ti = 0; ti < tabs.length; ti++) {\n        var tab = tabs[ti];\n        var labelEl = tab.querySelector ? tab.querySelector('.tb-label') : null;\n        if (!labelEl || String(labelEl.textContent || '').trim() !== '\u7247\u5355') continue;\n        labelEl.textContent = '\u6211\u7684';\n        var ico = tab.querySelector ? tab.querySelector('.tb-ico') : null;\n        if (ico) ico.innerHTML = '<svg viewBox=\"0 0 24 24\" width=\"22\" height=\"22\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"8\" r=\"3.5\"/><path d=\"M5 20c1.2-3.2 3.8-4.8 7-4.8s5.8 1.6 7 4.8\"/></svg>';\n        tab.setAttribute('data-android-mine-tab', '1');\n        tab.setAttribute('href', '#');\n        tab.setAttribute('aria-label', '\u6211\u7684');\n        if (!tab.__androidMineBound) {\n          tab.__androidMineBound = true;\n          tab.addEventListener('click', function (event) {\n            event.preventDefault();\n            event.stopImmediatePropagation();\n            androidSyncLibraryFromNativeQueue();\n            openMinePage();\n          });\n        }\n      }\n    }\n  }\n  if (androidHost) {\n    var androidMineCastSchedule = function () { androidApplyMineTabAndCast(); };\n    androidMineCastSchedule();\n    setTimeout(androidMineCastSchedule, 400);\n    setTimeout(androidMineCastSchedule, 1200);\n    setTimeout(androidMineCastSchedule, 2500);\n    setInterval(androidMineCastSchedule, 2000);\n    onWindow('popstate', androidMineCastSchedule);\n    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', androidMineCastSchedule, { once: true });\n  }\n\n  if (document.readyState === 'loading') {\n    document.addEventListener('DOMContentLoaded', prepareLayout, { once: true });\n  } else {\n    prepareLayout();\n  }"
  },
  {
    "name": "reg046-mirroring-pause-guard",
    "find": "    if (video && !video.webkitDisplayingFullscreen && video.webkitPresentationMode !== 'picture-in-picture') video.pause();",
    "replace": "    if (video && !window.__zhuijuMirroring && !video.webkitDisplayingFullscreen && video.webkitPresentationMode !== 'picture-in-picture') video.pause();"
  },
  {
    "name": "reg046-mirroring-keepalive",
    "find": "  function prepareLayout() {",
    "replace": "  /* REG-046：Android 在线播放保活——把主视频播放状态报给原生，原生据此加/去屏幕常亮与投屏 WakeLock。\n     只在 Android 宿主（__zhuijuAndroidHost）发；iOS 不发新动作，行为不变。 */\n  function reportPlaybackActive() {\n    if (window.__zhuijuAndroidHost !== true) return;\n    var main = document.getElementById('video');\n    postNative({ action: 'playbackActive', playing: !!(main && !main.paused && !main.ended) });\n  }\n  document.addEventListener('play', reportPlaybackActive, true);\n  document.addEventListener('pause', reportPlaybackActive, true);\n  document.addEventListener('ended', reportPlaybackActive, true);\n\n  function prepareLayout() {"
  },
  {
    "name": "android-battery-entry",
    "find": "  function androidApplyMineTabAndCast() {\n    if (!androidHost) return;",
    "replace": "  function androidEnsureBatteryEntry() {\n    if (!androidHost) return;\n    var settings = document.getElementById('iosSettingsBody');\n    if (settings && !document.getElementById('androidBatterySettingsRow')) {\n      var row = document.createElement('button');\n      row.type = 'button';\n      row.className = 'ios-set-row';\n      row.id = 'androidBatterySettingsRow';\n      row.setAttribute('data-ios-act', 'open-battery-settings');\n      row.innerHTML = '<span><b>投屏电池设置</b><small>把电池设为不受限制，锁屏投屏才不会被系统杀掉</small></span><span>›</span>';\n      settings.appendChild(row);\n    }\n    var mine = document.getElementById('iosMinePage');\n    if (mine && !document.getElementById('androidBatteryMineRow')) {\n      var foot = mine.querySelector ? mine.querySelector('.ip-foot') : null;\n      if (foot) {\n        var entry = document.createElement('button');\n        entry.type = 'button';\n        entry.id = 'androidBatteryMineRow';\n        entry.setAttribute('data-ios-act', 'open-battery-settings');\n        entry.setAttribute('aria-label', '投屏电池设置');\n        entry.textContent = '投屏电池设置';\n        entry.style.cssText = 'appearance:none;border:0;background:transparent;color:#16e09d;font-size:12px;font-weight:600;padding:6px 8px;margin-left:auto';\n        foot.appendChild(entry);\n      }\n    }\n  }\n  function androidApplyMineTabAndCast() {\n    if (!androidHost) return;\n    androidEnsureBatteryEntry();"
  },
  {
    "name": "android-battery-entry-settings",
    "find": "    settingsSheet = sheet;\n    syncSettingsSheet();",
    "replace": "    settingsSheet = sheet;\n    syncSettingsSheet();\n    if (androidHost && typeof androidEnsureBatteryEntry === 'function') androidEnsureBatteryEntry();"
  },
  {
    "name": "android-battery-entry-mine",
    "find": "    document.body.appendChild(page);\n    return page;\n  }\n\n  function openMinePage() {",
    "replace": "    document.body.appendChild(page);\n    if (androidHost && typeof androidEnsureBatteryEntry === 'function') androidEnsureBatteryEntry();\n    return page;\n  }\n\n  function openMinePage() {"
  },
  {
    "name": "android-battery-action",
    "find": "    if (act === 'open-native-library' && androidSupportsNativeAction('myDownloads')) {",
    "replace": "    if (act === 'open-battery-settings' && androidSupportsNativeAction('openBatterySettings')) {\n      postNative({ action: 'openBatterySettings' });\n      return true;\n    }\n    if (act === 'open-native-library' && androidSupportsNativeAction('myDownloads')) {"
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
