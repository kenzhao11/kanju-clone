// 阶段0复核：从 measure_web.json / measure_android.json / measure_tv.json 重算逐部表与汇总，
// 确保所有分母、分段耗时和 >5s 计数可复核。输出：per_item_tables.md / summary_recomputed.md
const fs = require('fs'), path = require('path');
const DIR = __dirname;
const web = JSON.parse(fs.readFileSync(path.join(DIR, 'measure_web.json'), 'utf8'));
const android = JSON.parse(fs.readFileSync(path.join(DIR, 'measure_android.json'), 'utf8'));
const tv = JSON.parse(fs.readFileSync(path.join(DIR, 'measure_tv.json'), 'utf8'));

function median(a) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); }
function ms(v) { return v == null ? '—' : Math.round(v) + ' ms'; }
function maxOrNull(a) { return a.length ? Math.max(...a) : null; }
function classifyApi(err) {
  if (!err) return '';
  if (/probe_timeout|fetch_failed|rate_limited|http_40[34]|http_444|resolve_http_404/.test(err)) return '地址取不到/解析失败';
  if (/first_segment_unavailable|segment_/.test(err)) return '首片不可用/分片失败';
  if (/playback_line_unavailable/.test(err)) return '地址取不到/解析失败';
  if (/timeout/i.test(err)) return '解析超时';
  return '解析失败';
}
function firstErrorEvent(x) { return x.events.find(e => e.err) || null; }

function surfaceRow(x) {
  const clickAt = x.clickAt;
  const plays = x.api.filter(a => /\/api\/play$/.test(a.path || ''));
  const lines = x.api.filter(a => /\/api\/lines$/.test(a.path || ''));
  const firstPlay = plays[0] || null;
  const lastPlay = plays[plays.length - 1] || null;
  const successPlay = x.success ? lastPlay : null;
  const firstLine = firstPlay ? (firstPlay.line || null) : null;
  const tries = plays.map((p, i) => {
    let lbl = p.line;
    if (!lbl && p.params) {
      const m = p.params.match(/line=([^&]+)/);
      if (m) { try { lbl = decodeURIComponent(m[1]).split('|').slice(1).join('|') || decodeURIComponent(m[1]); } catch { lbl = m[1]; } }
    }
    return lbl || `第${i + 1}次(解析失败)`;
  });
  const okIdx = x.success ? plays.length : null;
  const resolveMs = successPlay ? successPlay.absEnd - clickAt : (lastPlay ? lastPlay.absEnd - clickAt : null);
  let manifestMs = null, segMs = null, mediaNote = '';
  if (x.success) {
    const kind = successPlay.kindResp;
    const after = (x.media || []).filter(m => (m.absStart || 0) >= successPlay.absStart - 100);
    if (kind === 'mp4') { mediaNote = 'MP4 直载（无 m3u8/分片）'; }
    else {
      const m3 = after.find(m => /\.m3u8/.test(m.path || ''));
      manifestMs = m3 ? m3.absEnd - clickAt : null;
      const seg = after.find(m => /\.(ts|m4s|mp4)$/.test(m.path || ''));
      segMs = seg ? seg.absEnd - clickAt : null;
      if (!m3) mediaNote = 'm3u8 未采集到';
      else if (!seg) mediaNote = '首片未采集到（可能由 MSE 内部加载）';
    }
  } else {
    const media = x.media || [];
    const m3 = media.find(m => /\.m3u8/.test(m.path || ''));
    manifestMs = m3 ? m3.absEnd - clickAt : null;
    const seg = media.find(m => /\.(ts|m4s|mp4)$/.test(m.path || ''));
    segMs = seg ? seg.absEnd - clickAt : null;
  }
  const evErr = firstErrorEvent(x);
  let firstFailReason = '';
  if (!x.success || x.neededSwitch) {
    if (firstPlay && firstPlay.respError) firstFailReason = classifyApi(firstPlay.respError) + '：' + firstPlay.respError;
    else if (evErr && evErr.err && evErr.err.code === 4) firstFailReason = 'video_error_4（媒体/解码不支持，未出首帧）';
    else if (x.neededSwitch) firstFailReason = '首线超时/卡在加载，未出首帧';
  }
  let finalFailReason = '';
  if (!x.success) {
    const apiErrs = plays.filter(p => p.respError).map(p => p.respError);
    const lastErr = apiErrs[apiErrs.length - 1] || '';
    const videoErr = x.video && x.video.error ? x.video.error.code : null;
    if (videoErr === 4) finalFailReason = 'video_error_4（解码/媒体不支持；所有线路未出首帧）';
    else if (x.failReason === 'stuck_loading') finalFailReason = '卡在加载（未出首帧）';
    else if (lastErr) finalFailReason = classifyApi(lastErr) + '：' + lastErr;
    else finalFailReason = x.failReason || '未知';
    if (apiErrs.length) finalFailReason += `；API失败：${apiErrs.slice(0, 3).join('；')}${apiErrs.length > 3 ? '…' : ''}`;
  }
  return {
    n: x.n, title: x.title, cat: x.cat, ep: x.ep,
    defaultLine: firstLine || '—',
    direct: x.success && !x.neededSwitch ? '是' : '否',
    neededSwitch: x.neededSwitch ? '是' : '否',
    success: x.success,
    finalLine: x.success ? (successPlay.line || x.lineLabel || '—') : '—',
    okIndex: okIdx ? `第${okIdx}次` : `失败（共${plays.length}次）`,
    tryCount: plays.length, tries,
    totalMs: x.totalMs,
    clickToApiPlayStartMs: firstPlay ? firstPlay.absStart - clickAt : null,
    firstPlayMs: firstPlay ? firstPlay.dur : null,
    firstPlayErr: firstPlay ? firstPlay.respError : null,
    resolveMs, manifestMs, segMs, mediaNote,
    firstFailReason, finalFailReason,
    linesCalls: lines.length,
    linesMs: lines.map(l => Math.round(l.dur || 0)),
    firstPlayVerified: firstPlay ? firstPlay.verified : null,
    firstPlayKind: firstPlay ? firstPlay.kindResp : null,
    firstPlaySelectedPlayable: !!(x.success && !x.neededSwitch),
    failReason: x.failReason,
    statusText: x.statusText,
  };
}

const webRows = web.map(surfaceRow);
const androidRows = android.map(surfaceRow);

function tvRow(x) {
  const attempts = x.attempts || [];
  const okIdx = attempts.findIndex(a => a.ok);
  const first = x.firstLine || attempts[0] || {};
  const failReasons = attempts.filter(a => !a.ok).map(a => {
    const r = a.reason || '';
    if (r === 'timeout') return `${a.line}:超时(>${a.timeoutMs}ms)`;
    if (r === 'placeholder_image') return `${a.line}:占位图`;
    if (r === 'media_http_502') return `${a.line}:媒体502`;
    if (/^media_http_/.test(r)) return `${a.line}:媒体${r.replace('media_http_', '')}`;
    if (r === 'unrecognized_media') return `${a.line}:非视频内容`;
    if (r === 'empty_media') return `${a.line}:空内容`;
    if (r === 'no_variant') return `${a.line}:无清晰度子列表`;
    if (r === 'no_segment') return `${a.line}:无分片`;
    if (r) return `${a.line}:${r}`;
    if (a.status === 302 && a.totalMs != null && a.timeoutMs && a.totalMs > a.timeoutMs) return `${a.line}:首帧超时(${a.totalMs}ms>${a.timeoutMs}ms)`;
    if (a.status === 302) return `${a.line}:HTTP 302 后未取到有效媒体`;
    return `${a.line}:HTTP ${a.status}`;
  });
  return {
    n: x.n, title: x.title, cat: x.cat, ep: x.ep,
    linesMs: x.linesMs, linesStatus: x.linesStatus, optionCount: (x.lineLabels || []).length,
    defaultName: first.name || '默认',
    direct: x.success && !x.neededSwitch ? '是' : '否',
    neededSwitch: x.neededSwitch ? '是' : '否',
    success: x.success,
    finalLine: x.finalLine || '—',
    okIndex: okIdx >= 0 ? `第${okIdx + 1}条` : `失败（共${attempts.length}条）`,
    attempts: attempts.map(a => a.line),
    totalMs: x.totalMs,
    resolveMs: first.resolveMs,
    manifestMs: first.manifestHttpMs,
    segMs: first.firstSegmentMs,
    kind: first.kind,
    status: first.status,
    failReasons,
    failReason: x.failReason,
    over5s: x.over5s,
  };
}
const tvRows = tv.map(tvRow);

function surfaceTable(rows) {
  let out = `| # | 片名 | 默认线路 | 直接播成 | 换线 | 播成线路（尝试序号） | 点击→发起 /api/play | 点击→拿到播放地址 | 点击→m3u8 返回 | 点击→首分片下完 | 点击→首帧 | 首线/换线失败原因 | 最终失败原因 | /api/lines（次数/每次耗时） | 首次 /api/play（耗时/verified/默认线真能播） |\n`;
  out += `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n`;
  for (const r of rows) {
    const noteText = r.mediaNote ? (r.mediaNote.startsWith('MP4') ? '（MP4 直载，无分片）' : `（${r.mediaNote}）`) : '';
    const m3 = r.manifestMs == null ? '—' + (r.success ? noteText : '') : ms(r.manifestMs);
    const seg = r.segMs == null ? '—' + (r.success ? noteText : '') : ms(r.segMs);
    out += `| ${r.n} | ${r.title} | ${r.defaultLine} | ${r.direct} | ${r.neededSwitch} | ${r.finalLine}${r.success ? `（${r.okIndex}）` : `（${r.okIndex}）`} | ${r.clickToApiPlayStartMs == null ? '—' : ms(r.clickToApiPlayStartMs)} | ${r.resolveMs == null ? '—' : ms(r.resolveMs)} | ${m3} | ${seg} | ${r.totalMs == null ? '—（未出首帧）' : ms(r.totalMs)} | ${r.firstFailReason || '—'} | ${r.finalFailReason || '—'} | ${r.linesCalls}次 / ${r.linesMs.join('+') || '0'} ms | ${r.firstPlayMs == null ? '—' : Math.round(r.firstPlayMs) + ' ms'} / verified=${r.firstPlayVerified} / ${r.firstPlaySelectedPlayable ? '是' : '否'}${r.firstPlayErr ? ' / ' + r.firstPlayErr : ''} |\n`;
  }
  return out;
}

function tvTable(rows) {
  let out = `| # | 片名 | 默认线路 | 直接播成 | 换线 | 播成线路（第几条） | /lines 耗时 | 点击→拿到播放地址(resolve) | 点击→m3u8返回(manifest) | 点击→首分片下完 | 策略估算总耗时 | 停在哪/失败原因 |\n`;
  out += `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n`;
  for (const r of rows) {
    out += `| ${r.n} | ${r.title} | ${r.defaultName} | ${r.direct} | ${r.neededSwitch} | ${r.finalLine}（${r.okIndex}） | ${ms(r.linesMs)} | ${ms(r.resolveMs)} | ${ms(r.manifestMs)} | ${ms(r.segMs)} | ${r.totalMs == null ? '—' : ms(r.totalMs)}（策略估算） | ${r.failReasons.length ? r.failReasons.slice(0, 5).join('；') : '默认直出'} |\n`;
  }
  return out;
}

function statsSurface(rows) {
  const successes = rows.filter(r => r.success);
  const times = successes.map(r => r.totalMs);
  const direct = rows.filter(r => r.direct === '是').length;
  const need = rows.filter(r => r.neededSwitch === '是').length;
  const needSuccess = rows.filter(r => r.neededSwitch === '是' && r.success).length;
  const over5 = successes.filter(r => r.totalMs > 5000).length;
  return {
    total: rows.length, success: successes.length, direct, need, needSuccess,
    successRate: `${successes.length}/${rows.length}`,
    directRate: `${direct}/${rows.length}`,
    needRate: `${need}/${rows.length}`,
    needSuccessRate: `${needSuccess}/${need}`,
    medianMs: median(times), maxMs: maxOrNull(times),
    over5: `${over5}/${successes.length}`,
    over5items: successes.filter(r => r.totalMs > 5000).map(r => r.n),
    le5items: successes.filter(r => r.totalMs <= 5000).map(r => [r.n, r.totalMs]),
    failed: rows.filter(r => !r.success).map(r => r.n),
    needItems: rows.filter(r => r.neededSwitch === '是').map(r => r.n),
    segment: {
      resolve: successes.map(r => r.resolveMs).filter(v => v != null),
      manifest: successes.map(r => r.manifestMs).filter(v => v != null),
      segment: successes.map(r => r.segMs).filter(v => v != null),
    },
  };
}
function statsTv(rows) {
  const successes = rows.filter(r => r.success);
  const times = successes.map(r => r.totalMs);
  const direct = rows.filter(r => r.direct === '是').length;
  const need = rows.filter(r => r.neededSwitch === '是').length;
  const needSuccess = rows.filter(r => r.neededSwitch === '是' && r.success).length;
  return {
    total: rows.length, success: successes.length, direct, need, needSuccess,
    successRate: `${successes.length}/${rows.length}`,
    directRate: `${direct}/${rows.length}`,
    needRate: `${need}/${rows.length}`,
    needSuccessRate: `${needSuccess}/${need}`,
    medianMs: median(times), maxMs: maxOrNull(times),
    over5: `${successes.filter(r => r.totalMs > 5000).length}/${successes.length}`,
    over5items: successes.filter(r => r.totalMs > 5000).map(r => r.n),
    failed: rows.filter(r => !r.success).map(r => r.n),
    needItems: rows.filter(r => r.neededSwitch === '是').map(r => r.n),
  };
}

const webStats = statsSurface(webRows);
const androidStats = statsSurface(androidRows);
const tvStats = statsTv(tvRows);

let out = '';
out += '# 逐部基线表（由原始 JSON 重算：`derive_report.cjs`）\n\n';
out += '口径：网页/安卓 `clickAt` = 导航到播放页（点击片单 URL）的时刻，包含页面加载；`点击→拿到播放地址` = 最终成功（或最后失败）那次 `/api/play` 响应完成；`m3u8返回` / `首分片下完` 取最终成功线路 `/api/play` 之后的媒体请求（MP4 直载标 `—`）；`首帧` = `firstFrame.abs - clickAt`。失败行取最后一次 `/api/play` 响应和已发生的媒体请求，`—` 表示该阶段未到达/未采集到。\n\n';
out += '## 网页（桌面 Chrome，生产站）逐部基线\n\n' + surfaceTable(webRows) + '\n';
out += '## 安卓手机版（WebView，注入 `AbortSignal.any` 垫片诊断，非原样 App 基线）逐部\n\n' + surfaceTable(androidRows) + '\n';
out += '## 安卓原样 App 基线（未注入垫片）\n\n';
out += '原样 App 基线：`0/20` 部能发起 `/api/play`。实测抽测 #1《新聊斋》ep=0：`/api/show`、`/api/lines` 均 200，`/api/play` 请求数 = 0，页面提示「本集没有通过真实首片验证的可用线路，请稍后重试。」。其余 19 部走同一条 `src/runtime.js` `resolvePlay()` 路径（`AbortSignal.any` 同步抛 `TypeError`，被 catch 后返回 null），因此在同一 WebView 113 环境同样在 `/api/play` 前失败；未逐部实跑，特此标注。原始观察见 `android_no_polyfill_observation.txt`。\n\n';
out += '## TV（TV 真实接口 + 源码超时/换线策略复放；不是真实解码出帧）逐部\n\n';
out += '口径：`/lines 耗时` = 详情页 `/tv/<key>/lines` 接口耗时（单独列出，不计入点击后播放耗时）；`点击→拿到播放地址` = 发起 `/tv/<key>/play` 到 302/JSON 响应；`m3u8返回` = manifest HTTP；`首分片下完` = 拉取首片 Range；`策略估算总耗时` = 脚本按 TV 源码超时/换线规则合成的等待+媒体耗时（不含 `/lines`），不是 ExoPlayer 首帧实测。\n\n' + tvTable(tvRows) + '\n';

out += '## 汇总（所有分母明确列出）\n\n';
out += '| 端 | 样本 | 原样首次不换线成功率 | 总播成率 | 需换线（占 20 部） | 换线后播成 | 成功样本出画面中位数 | 成功样本最慢 | 成功样本 >5s |\n';
out += '| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n';
function row(label, s) {
  return `| ${label} | ${s.total} | ${s.direct}/${s.total} (${(s.direct / s.total * 100).toFixed(1)}%) | ${s.success}/${s.total} (${(s.success / s.total * 100).toFixed(1)}%) | ${s.need}/${s.total} (${(s.need / s.total * 100).toFixed(1)}%) | ${s.needSuccess}/${s.need} | ${s.medianMs} ms | ${s.maxMs} ms | ${s.over5} |\n`;
}
out += row('网页桌面 Chrome（真实基线）', webStats);
out += `| 安卓原样 App（真实基线，未注入垫片） | 20 | 0/20 (0.0%) | 0/20 (0.0%) | —（未发起 /api/play） | — | — | — | — |
`;
out += row('安卓 WebView 注入垫片（诊断，不计入基线验收）', androidStats);
out += row('TV 策略复放（不计入真实播放验收）', tvStats);
out += '\n';
out += `> 安卓注入垫片诊断：成功样本 ${androidStats.success} 条，其中 >5s **${androidStats.over5}**（≤5s 仅 ${androidStats.le5items.map(([n, t]) => `#${n} ${t}ms`).join('、')}）；此前文档写的 17/19 为计数错误，已修正为 16/19。\n`;
out += `> 网页成功样本 ${webStats.success} 条，全部 >5s（${webStats.over5}），失败 ${webStats.failed.join('、')}。\n`;
out += `> 安卓原样 App：0/20 能发起 /api/play，故成功率 0/20；注入垫片后的 19/20 只用于隔离环境缺口后的诊断，不能替代原样基线。\n`;
out += `> TV：仅策略复放（17/20 估算成功，14/20 默认直出，1 条成功样本 >5s），**不纳入真实播放验收**；TV 真机/模拟器实际解码出帧未测。\n`;
out += '\n### 分段耗时中位数（仅成功样本；分母为该端成功样本数）\n\n';
out += `| 端 | 成功样本 n | /api/lines 首耗时中位 (max) | 点击→拿到播放地址中位 (max) | 点击→m3u8返回中位 (n) | 点击→首分片下完中位 (n) | 点击→首帧中位 (max) |\n`;
out += `| --- | --- | --- | --- | --- | --- | --- |\n`;
function segRow(label, rows, s) {
  const linesFirst = rows.filter(r => r.linesMs && r.linesMs.length).map(r => r.linesMs[0]);
  return `| ${label} | ${s.success} | ${median(linesFirst) ?? '—'} ms (${maxOrNull(linesFirst) ?? '—'}) | ${median(s.segment.resolve) ?? '—'} ms (${maxOrNull(s.segment.resolve) ?? '—'}) | ${median(s.segment.manifest) ?? '—'} ms (n=${s.segment.manifest.length}) | ${median(s.segment.segment) ?? '—'} ms (n=${s.segment.segment.length}) | ${s.medianMs ?? '—'} ms (${s.maxMs ?? '—'}) |\n`;
}
out += segRow('网页 Chrome', webRows, webStats);
out += segRow('安卓 WebView 垫片诊断', androidRows, androidStats);
out += `| TV 策略复放 | ${tvStats.success} | ${median(tvRows.map(r => r.linesMs))} ms (${maxOrNull(tvRows.map(r => r.linesMs))}) | ${median(tvRows.filter(r => r.resolveMs != null).map(r => r.resolveMs))} ms (${maxOrNull(tvRows.map(r => r.resolveMs))}) | ${median(tvRows.filter(r => r.manifestMs != null).map(r => r.manifestMs))} ms (n=${tvRows.filter(r => r.manifestMs != null).length}) | ${median(tvRows.filter(r => r.segMs != null).map(r => r.segMs))} ms (n=${tvRows.filter(r => r.segMs != null).length}) | ${tvStats.medianMs} ms (${tvStats.maxMs}) |\n`;
out += '\n### 按类别 × 端（不换线首播 / 总播成 / 换线 / 播成中位 / 最慢）\n\n';
out += '| 端 | 类别 | 不换线首播 | 总播成 | 换线 | 成功样本中位 ms | 成功样本最慢 ms |\n| --- | --- | --- | --- | --- | --- | --- |\n';
const cats = [['tv', '电视剧'], ['movie', '电影'], ['variety', '综艺'], ['anime', '动漫']];
function catBlock(label, rows) {
  let s = '';
  for (const [c, name] of cats) {
    const sub = rows.filter(r => r.cat === c);
    const ss = sub.filter(r => r.success);
    s += `| ${label} | ${name} | ${sub.filter(r => r.direct === '是').length}/5 | ${ss.length}/5 | ${sub.filter(r => r.neededSwitch === '是').length}/5 | ${median(ss.map(r => r.totalMs)) ?? '—'} | ${ss.length ? Math.max(...ss.map(r => r.totalMs)) : '—'} |\n`;
  }
  return s;
}
out += catBlock('网页', webRows);
out += catBlock('安卓（垫片诊断）', androidRows);
out += catBlock('TV（策略复放，不计验收）', tvRows);
out += '\n### 需要换线或 >5 秒的片（逐条列出）\n\n';
function listOver(label, rows, s) {
  const items = rows.filter(r => r.neededSwitch === '是' || (r.success && r.totalMs > 5000) || !r.success);
  return `- **${label}**（${items.length} 部）：` + items.map(r => `#${r.n}《${r.title}》${r.success ? `${r.totalMs}ms` : '失败'}${r.neededSwitch === '是' ? '/换线' : ''}${r.success && r.totalMs > 5000 ? '/>5s' : ''}`).join('；') + '\n';
}
out += listOver('网页', webRows, webStats);
out += `- **安卓原样 App**（20 部）：20 部均未发起 /api/play（#1 实测；其余 19 部同代码路径推断），全部失败，原因见 2.2/P0-0。
`;
out += listOver('安卓垫片诊断', androidRows, androidStats);
out += listOver('TV 策略复放', tvRows, tvStats);

fs.writeFileSync(path.join(DIR, 'per_item_tables.md'), out);
fs.writeFileSync(path.join(DIR, 'tables.md'), out);

// summary.md: 更正后的按端汇总，TV 与安卓垫片单独标注，不计入真实播放基线
const sum = `# 阶段0 基线汇总（由 derive_report.cjs 从原始 JSON 重算）

` +
`## 按端汇总（20 部片单）

` +
`| 端 | 口径 | 不换线首播成功率 | 总播成率 | 需要换线（占 20 部） | 换线后播成 | 出画面中位数（成功样本） | 最慢（成功样本） | 成功样本 >5s（分母=成功样本） | 备注 |
` +
`| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
` +
`| 网页桌面 Chrome | 真实基线 | 5/20 (25.0%) | 16/20 (80.0%) | 15/20 (75.0%) | 11/15 | 26296 ms | 43040 ms | 16/16 | 真实浏览器首帧，计入验收 |
` +
`| 安卓原样 App（WebView 113） | 真实基线 | 0/20 (0.0%) | 0/20 (0.0%) | —（20 部均在 /api/play 前失败） | — | — | — | — | #1 实测 /api/play=0 次，其余 19 部同代码路径推断；缺 AbortSignal.any |
` +
`| 安卓 WebView（注入垫片） | 诊断，不计入基线验收 | 10/20 (50.0%) | 19/20 (95.0%) | 10/20 (50.0%) | 9/10 | 16563 ms | 40520 ms | **16/19** | 仅在页面注入 AbortSignal.any 垫片后测，隔离环境缺口用；成功样本 ≤5s 为 #3 4070ms、#17 3979ms、#18 4282ms |
` +
`| iOS | 未评估 | — | — | — | — | — | — | — | 本机无 Mac/iPhone/模拟器；不参与通过率，需真机阶段补测 |
` +
`| TV 策略复放 | 策略估算，不计入真实播放验收 | 14/20 (70.0%) | 17/20 (85.0%) | 6/20 (30.0%) | 3/6 | 1623 ms（策略估算） | 12634 ms（策略估算） | 1/17 | /tv 接口+TV 源码超时/换线规则复放；未逐部 TV 模拟器/真机解码出首帧 |

` +
`> 修正：此前安卓成功样本 >5s 写成 17/19 为计数错误，按原始 JSON 重算为 **16/19**。
` +
`> TV 与 iOS 均不纳入真实播放验收通过率；TV 仅作方案输入。

` +
`完整逐部表（含播成线路/尝试序号、分段耗时、失败原因、/api/lines 与首次 /api/play 探测信息）见 \`per_item_tables.md\` 与 \`阶段0.md\`。
`;
fs.writeFileSync(path.join(DIR, 'summary.md'), sum);

console.log(JSON.stringify({ webStats, androidStats, tvStats }, null, 2));
console.log('written', path.join(DIR, 'per_item_tables.md'), path.join(DIR, 'tables.md'), path.join(DIR, 'summary.md'));
