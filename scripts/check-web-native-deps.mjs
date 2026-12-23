#!/usr/bin/env node
/**
 * 检查网页改版没有破坏 iOS / Android 注入层依赖的 DOM 契约。
 * 用法：node scripts/check-web-native-deps.mjs
 * 只做静态检查，不联网、不启动浏览器；可在每次改网页后运行。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))

const webFiles = [
  'index.html',
  'src/shell.js',
  'src/icons.js',
  'src/pages/home.js',
  'src/pages/player.js',
  'src/api.js',
  'src/runtime.js',
  'src/player-hbo.js',
  'player/index.html',
  'src/pages/history.js',
  'src/pages/download.js',
  'src/pages/playlists.js',
  'src/player-ctrl.js',
  'src/settings-panel.js',
  'src/styles.css',
  'src/styles-player.css',
  'src/styles-settings.css',
]
const nativeFiles = [
  'ios/ZhuijuAI/WebViewController.swift',
  'ios/ZhuijuAI/AppBootstrap.js',
  'ios-shell/ZhuijuH5/WebViewController.swift',
  'ios-shell/ZhuijuH5/AppBootstrap.js',
  'android/app/src/phone/assets/app-bootstrap.js',
  'android/app/src/phone/java/org/dpdns/zhuiju/PhoneActivity.java',
]

const webText = webFiles.filter(exists).map(read).join('\n')
const nativeText = nativeFiles.filter(exists).map(read).join('\n')
let distText = ''
if (exists('dist')) {
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(html|js|css)$/.test(entry.name)) distText += '\n' + fs.readFileSync(full, 'utf8')
    }
  }
  walk(path.join(ROOT, 'dist'))
}
const combined = webText + '\n' + distText

const failures = []
const checks = []
function check(label, ok, detail = '') {
  checks.push({ label, ok, detail })
  if (!ok) failures.push(detail ? `${label} (${detail})` : label)
}

// 1) 页面必须保留的 ID（原生直接读取/点击的网页节点）
const requiredIds = [
  'video', 'player', 'pwEpCount', 'pwEpList', 'pwEpGrid', 'q', 'days',
  'btnDm', 'btnDmSet', 'bigPlay', 'plSeek', 'plTime', 'lineList',
  'qualityPill', 'qualityInline', 'rateNum', 'plGear', 'plLines', 'plDm', 'plEps',
]
for (const id of requiredIds) {
  const inWeb = new RegExp(`id=["']${id}["']|getElementById\\(["']${id}["']\\)`).test(webText)
  const inDist = !distText || new RegExp(`id=["']${id}["']|getElementById\\(["']${id}["']\\)`).test(distText)
  check(`#${id}`, inWeb && inDist, !inWeb ? 'missing in src' : 'missing in dist')
}

// 2) 原生注入层依赖的 class / 选择器（至少在源码或样式里保留）
const requiredClasses = [
  'ep', 'pw-title', 'pw-caret', 'pw-card-bg', 'ph-title', 'ph-subtitle',
  'day', 'topbar', 'page-head', 'tabbar', 'tab', 'tb-label', 'tb-ico',
  'dm-layer', 'dm-input', 'pw-cast', 'pl-line', 'pl-line-list',
  'pw-epgrid', 'pw-eplist', 'pw-ephead', 'pw-acts', 'pw-tabs',
  'pw-side', 'pw-grid', 'pw-stage', 'pl-picture', 'pl-ctrl', 'pl-btns',
]
for (const cls of requiredClasses) {
  const re = new RegExp(`(^|[^A-Za-z0-9_-])\\.?${cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9_-]|$)`)
  check(`.${cls}`, re.test(combined))
}
check('.ep.on', /\.ep\.on|class="ep[^\n]*\bon\b/.test(combined) || (combined.includes('ep') && combined.includes("' on'")))
check('.day.on', /\.day\.on|class="day[^\n]*\bon\b/.test(combined) || (combined.includes('day') && combined.includes("'on'")))
check('.pl-line.on', /\.pl-line\.on/.test(combined) || (combined.includes('pl-line') && combined.includes('on')))

// 3) 网页侧实际提供的 data-* 属性
const requiredDataAttrs = [
  'data-action', 'data-ep', 'data-pw-act', 'data-pw-tab',
  'data-set-switch', 'data-set-select', 'data-set-range', 'data-set-nav', 'data-theme-set',
]
for (const attr of requiredDataAttrs) {
  check(`[${attr}]`, combined.includes(attr))
}
// 原生注入层自己使用/生成的属性：保留在原生脚本契约中，网页不得误删
const nativeOwnedDataAttrs = [
  'data-play', 'data-line', 'data-setting-action', 'data-setting-toggle',
  'data-theme-setting', 'data-dm-setting', 'data-dl-delete', 'data-dl-path', 'data-dl-command',
]
for (const attr of nativeOwnedDataAttrs) {
  check(`native [${attr}]`, nativeText.includes(attr))
}

// 4) 页面路由与原生会改写的 API 路径
const requiredPaths = [
  '/player/', '/library/history/', '/library/sessions/', '/download/', '/playlists/',
  '/api/play', '/api/list', '/api/user/progress', '/api/health',
]
for (const p of requiredPaths) {
  check(`path ${p}`, combined.includes(p))
}

// 5) 原生调用网页/网页回调的全局函数名（原生脚本里必须仍然存在）
const requiredGlobals = [
  '__zhuijuStorage', '__zhuijuPlayOnline', '__zhuijuDownloads', '__zhuijuDownload',
  '__zhuijuOfflineProgress', '__zhuijuPlayerNotice', '__zhuijuOfflineSpeed',
  '__zhuijuCastResume', '__zhuijuHandleBack', '__zhuijuOpenDownloads',
  '__zhuijuMirroring', '__zhuijuAndroidHost', '__zhuijuAndroidNativeActions',
]
for (const g of requiredGlobals) {
  check(`window.${g}`, nativeText.includes(g))
  const overridden = new RegExp(`window\\.${g}\\s*=`).test(webText)
  check(`window.${g} not overwritten by web`, !overridden, 'web source assigns it')
}

// 6) 设置/登录/下载关键入口
check('settings hook', combined.includes('data-action="settings"') || combined.includes("data-action='settings'") || combined.includes('data-action=\"settings\"'))
check('login/logout hook', combined.includes('data-action') && combined.includes('logout'))
check('download action hook', combined.includes('data-pw-act') && combined.includes("'dl'"))
check('#ppDownload', combined.includes('ppDownload'))

const failed = checks.filter((c) => !c.ok)
console.log(`web-native dependency checks: ${checks.length - failed.length}/${checks.length} passed`)
if (failed.length) {
  for (const f of failed) console.log(`  FAIL ${f.label}${f.detail ? ` — ${f.detail}` : ''}`)
  process.exit(1)
}
console.log('OK: native DOM / class / data-* / route / window contracts preserved.')
