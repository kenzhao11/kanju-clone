#!/usr/bin/env node
// 网页片库/外观常驻门禁：片名覆盖率、海报分辨率/裁切、抽查集数不超官方、分类分页 ≥100 且无重复。
// 用法：
//   node scripts/check-web-catalog-display.mjs                 # 静态契约检查
//   node scripts/check-web-catalog-display.mjs --api <base>    # 追加 API 数据检查
//   node scripts/check-web-catalog-display.mjs --url <site>    # 追加真实浏览器 DOM 检查（需要 python + playwright）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const checks = []
const failures = []
function check(label, ok, detail = '') {
  checks.push({ label, ok: !!ok, detail })
  if (!ok) failures.push(`${label}${detail ? ` — ${detail}` : ''}`)
}

const shell = read('src/shell.js')
const home = read('src/pages/home.js')
const css = read('src/styles-premium.css')
const runtime = read('src/runtime.js')
const player = read('src/pages/player.js')
const data = read('src/data.js')
const worker = read('worker/api/src/index.js')

// 1) card-title：所有卡片有常显片名 + 小字
check('card-title: posterCard 输出带 title 的片名与小字', /class="p-title"[^>]*title=/.test(shell) && /cardMeta\(show\)/.test(shell) && /class="p-meta"/.test(shell))
check('card-title: 片名/小字默认可见（不再 hover 才显示）', /\.pcard-link \.p-title[\s\S]*?opacity:\s*1/.test(css) && /\.pcard-link \.p-meta[\s\S]*?opacity:\s*1/.test(css))
check('card-title: 继续观看显示「看到第N集」', /看到\$\{episodeLabel\}/.test(home))

// 2) poster：有 poster_hd 用 poster_hd；2:3 容器 + cover；仅高宽比 < 1.2 的横图模糊补边
check('poster: posterSrc 优先使用 poster_hd', /show\?\.poster_hd \|\| show\?\.poster/.test(shell))
check('poster: 卡片容器为 2:3 且 poster 统一 cover（center top）', /\.p-media[\s\S]*?aspect-ratio:\s*2 \/ 3/.test(css) && /\.pcard \.poster[\s\S]*?object-fit:\s*cover; object-position:\s*center top/.test(css))
check('poster: 只有高宽比 < 1.2 的横图才模糊补边（is-wide contain）', /naturalHeight\*5<this\.naturalWidth\*6/.test(shell) && /\.p-media\.is-wide \.poster[\s\S]*?object-fit:\s*contain/.test(css))
check('poster: 竖版卡片不再使用 16:9 cover 裁剪', !/\.hbo-home \.pcard \.poster\s*\{[^}]*aspect-ratio:\s*16 \/ 9/.test(css))
check('poster: 首页轮播只用合格横图（backdrop_hd）', /filter\(\(s\) => !!s\.backdrop_hd\)/.test(home) && /show\.backdrop_hd/.test(home))
check('poster: 详情背景只用 backdrop_hd，无合格横图用暗色渐变 + 侧边海报', /show\.backdrop_hd/.test(player) && /\.no-detail-backdrop \.pw-detail-bg/.test(css) && /premium-detail-poster/.test(read('src/player-hbo.js')))
check('poster: 详情选集为纯集数格子，无海报缩略图', !/\.ep-thumb\b/.test(css) && !/ep-thumb|decorateEpisodes/.test(read('src/player-hbo.js')))
check('poster: 加载失败回退片名占位图', /data-fb=/.test(shell) && /decodeURIComponent\(this\.dataset\.fb\)/.test(shell))

// 3) episode：去重/官方集数收口，全链路同一份列表
check('episode: API 合并模块与 /api/show 去重', /mergeEpisodes/.test(worker) && fs.existsSync(path.join(ROOT, 'worker/api/src/episode-merge.js')))
check('episode: 播放页与数据层使用同一合并函数', /mergeEpisodeList/.test(player) && /mergeEpisodeList/.test(data))

// 4) category：分页/地区子分类/到底提示/记忆
check('category: 每页 60 且首屏自动补足 ≥100', /BROWSE_PAGE\s*=\s*60/.test(home) && /items\.length\s*<\s*100/.test(home))
check('category: 滚动自动加载与到底提示', /browseSentinel/.test(home) && /IntersectionObserver/.test(home) && /已经到底了/.test(home))
check('category: 电视剧地区子分类与记忆', /LIBRARY_REGIONS/.test(home) && /kj-lib-tv-area/.test(home) && /data-tv-area/.test(home))
check('category: API 支持 areaGroup 与真实 total', /AREA_GROUPS/.test(worker) && /areaGroup/.test(worker) && /COUNT\(\*\)/.test(worker))
check('category: 前端列表请求携带 areaGroup', /params\.set\('areaGroup', b\.areaGroup\)/.test(home))

// 可选：API 数据检查（分类分页、地区归类、集数抽查）
const args = process.argv.slice(2)
const argOf = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : ''
}
const apiBase = argOf('--api') || process.env.CATALOG_API_BASE || ''
const siteUrl = argOf('--url') || process.env.CATALOG_URL || ''

function curlJson(url) {
  const r = spawnSync('curl', ['-sS', '--max-time', '40', url], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error((r.stderr || 'curl failed').slice(0, 200))
  return JSON.parse(r.stdout)
}
function officialCount(remarks) {
  const m = String(remarks || '').match(/更新至\s*(\d+)\s*集/) || String(remarks || '').match(/全\s*(\d+)\s*集/)
  return m ? Number(m[1]) : 0
}
const AREA_GROUPS = {
  cn: ['中国大陆'],
  kr: ['韩国'],
  jp: ['日本'],
  west: ['美国', '英国', '加拿大', '澳大利亚', '欧美', '法国', '德国', '意大利', '西班牙', '俄罗斯', '爱尔兰', '新西兰', '瑞典', '丹麦', '挪威', '芬兰', '荷兰', '比利时', '奥地利', '瑞士', '葡萄牙', '波兰', '捷克', '希腊', '土耳其', '以色列', '冰岛', '卢森堡', '罗马尼亚', '匈牙利', '保加利亚', '乌克兰'],
}

if (apiBase) {
  const base = apiBase.replace(/\/+$/, '')
  const cats = [['tv', '电视剧'], ['movie', '电影'], ['variety', '综艺'], ['anime', '动漫']]
  for (const [cat, label] of cats) {
    const ids = []
    let total = 0
    for (let page = 1; page <= 4 && ids.length < 100; page++) {
      const j = curlJson(`${base}/api/list?cat=${cat}&sort=heat&limit=60&page=${page}`)
      total = Number(j.total) || total
      const items = j.items || []
      for (const it of items) ids.push(it.id)
      if (items.length < 60 || (total && ids.length >= total)) break
    }
    const unique = new Set(ids).size
    check(`category: ${label} 可见 ≥100（或片库不足时全部可见）`, ids.length >= 100 || (total > 0 && ids.length === total), `total=${total} loaded=${ids.length}`)
    check(`category: ${label} 分页无重复`, unique === ids.length, `dups=${ids.length - unique}`)
  }
  for (const [group, expected] of Object.entries(AREA_GROUPS)) {
    const j = curlJson(`${base}/api/list?cat=tv&sort=heat&limit=60&page=1&areaGroup=${group}`)
    const sample = (j.items || []).slice(0, 20)
    const wrong = sample.filter((it) => !expected.includes(it.area)).length
    check(`category: 电视剧地区 ${group} 抽查 20 部归错数=0`, wrong === 0, `wrong=${wrong}`)
    let total = Number(j.total) || 0
    let loaded = (j.items || []).length
    if (total > loaded) {
      const j2 = curlJson(`${base}/api/list?cat=tv&sort=heat&limit=60&page=2&areaGroup=${group}`)
      loaded += (j2.items || []).length
    }
    const shortfall = total > 0 && total < 100
    check(`category: 电视剧地区 ${group} 数量`, total >= 100 || (shortfall && loaded === total), `total=${total}${shortfall ? '（片库不足，已注明）' : ''}`)
  }
  // 集数抽查：热门剧 20 + 综艺 5 + 动漫 5，不允许超过官方集数
  const picks = []
  for (const [cat, n] of [['tv', 20], ['variety', 5], ['anime', 5]]) {
    const j = curlJson(`${base}/api/list?cat=${cat}&sort=heat&limit=${n}&page=1`)
    picks.push(...(j.items || []).slice(0, n))
  }
  for (const item of picks) {
    const show = curlJson(`${base}/api/show?id=${encodeURIComponent(item.id)}`)
    const official = officialCount(show.remarks)
    const eps = show.episodes || []
    const labels = eps.map((e) => e.label)
    const uniqueLabels = new Set(labels).size
    if (official > 0) check(`episode: ${item.title} 不超过官方 ${official} 集`, eps.length <= official, `got=${eps.length}`)
    check(`episode: ${item.title} 集号无重复`, uniqueLabels === labels.length, `dups=${labels.length - uniqueLabels}`)
  }
  // 《交锋》专项
  const search = curlJson(`${base}/api/list?q=${encodeURIComponent('交锋')}&limit=30&page=1`)
  const jf = (search.items || []).find((it) => it.title === '交锋')
  if (jf) {
    const show = curlJson(`${base}/api/show?id=${encodeURIComponent(jf.id)}`)
    const labels = (show.episodes || []).map((e) => e.label)
    check('episode: 《交锋》显示 40 集且顺序无重复', labels.length === 40 && new Set(labels).size === 40 && labels[0] === '第1集' && labels[39] === '第40集', `got=${labels.length}`)
  } else {
    check('episode: 《交锋》可检索', false, 'not found')
  }
}

if (siteUrl) {
  const script = path.join(ROOT, 'scripts/catalog-browser-audit.py')
  const r = spawnSync(process.env.PYTHON_BIN || 'python', [script, siteUrl], { encoding: 'utf8', timeout: 240000 })
  if (r.status !== 0) {
    check('browser: DOM 检查脚本执行成功', false, (r.stderr || r.stdout || '').slice(0, 300))
  } else {
    try {
      const out = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')))
      check('card-title: 首页/片库/搜索/继续观看卡片片名可见比例=100%', out.cardTitleCoverage === 1, `coverage=${out.cardTitleCoverage}`)
      check('poster: 原始宽度不足显示宽度×dpr 的卡片数=0（接口小图另列）', out.posterUnderRes === 0, `underRes=${out.posterUnderRes}`)
      check('poster: 竖图被裁成横图张数=0', out.posterCropped === 0, `cropped=${out.posterCropped}`)
      check('category: 分类滚到底无重复且 ≥100（不足注明）', out.categoryNoDuplicates === true && out.categoryMinEnough === true, JSON.stringify(out.category || {}))
      check('episode: 《交锋》页面选集 40 集', out.jiaofengEpisodes === 40, `got=${out.jiaofengEpisodes}`)
    } catch (error) {
      check('browser: 解析 DOM 检查结果', false, String(error.message || error))
    }
  }
}

for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.label}${c.detail ? ` (${c.detail})` : ''}`)
console.log(`catalog display checks: ${checks.filter((c) => c.ok).length}/${checks.length} passed`)
if (failures.length) {
  console.error(`FAILED (${failures.length}):\n - ${failures.join('\n - ')}`)
  process.exit(1)
}
