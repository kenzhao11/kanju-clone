// D-a 复现测试：非手选、没带 preferred 的起播，线路和语言按原站默认语言桶 + 1080P 官方优先。
// 规则：
// 1. 语言桶跟原站默认线一致（label 末尾「 · 后缀」为语言桶，无后缀归默认语言桶 ''）。
// 2. 同桶有 1080P 官方线优先它；原站默认非 1080P 官方（如 720 官方B）时快路径不先探它。
// 3. 同桶没有 1080P 官方线就用原站默认线，且不被前端 quality=1080 拦掉。
// 4. 无原站默认记录沿用现有优先顺序；preferred、手选 strict、自动换线/升级规则不变。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const seg1080 = readFileSync(new URL('./fixtures/avc-1080.ts', import.meta.url))
const seg720 = readFileSync(new URL('./fixtures/avc-720.ts', import.meta.url))

function fixture(t, { lineOptions, originDefault = null, heights = {} } = {}) {
  const fetchLog = []
  const resolveLog = []
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const env = { KJ_SECRET: 'test-secret', DB: {
    prepare(sql) {
      return { bind(...args) {
        return {
          first: async () => sqlite.prepare(sql).get(...args),
          all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
          run: async () => ({ meta: sqlite.prepare(sql).run(...args) }),
        }
      } }
    },
    async batch(stmts) { for (const s of stmts) sqlite.prepare(s._sql).run(...s._args); return stmts.map(() => ({ results: [] })) },
  } }
  t.after(() => sqlite.close())
  // 用支持 options 参数的 mock 覆盖上面简单 mock（分离写更清晰）
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const url = new URL(input)
    fetchLog.push(url.pathname)
    if (url.pathname === '/v1/users/anonymous') {
      return new Response('{}', { status: 201, headers: { 'set-cookie': 'anonymous_id=anon-d; Path=/' } })
    }
    if (url.pathname === '/v1/playback/resolve-line') {
      const ticket = JSON.parse(options.body || '{}').ticket || ''
      resolveLog.push(ticket)
      const slow = { 't-b-slow': 1800 }[ticket] || 0
      if (slow) await new Promise((r) => setTimeout(r, slow))
      return Response.json({ line: { url: `https://media.example/${ticket}.m3u8` } })
    }
    if (url.pathname.match(/^\/v1\/playback\/resolve\//)) {
      return Response.json({ current_episode: { episode_number: 1 }, line_options: lineOptions })
    }
    if (url.hostname === 'media.example') {
      const name = url.pathname.split('/').pop()
      if (name.endsWith('.m3u8')) {
        const segName = name.includes('-720') ? 'seg-720.ts' : 'seg.ts'
        const r = new Response(`#EXTM3U\n#EXTINF:4,\n${segName}`, { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' } })
        Object.defineProperty(r, 'url', { value: url.href })
        return r
      }
      if (name.endsWith('.ts')) {
        const r = new Response(name.includes('-720') ? seg720 : seg1080, { headers: { 'content-type': 'video/mp2t', 'access-control-allow-origin': '*' } })
        Object.defineProperty(r, 'url', { value: url.href })
        return r
      }
    }
    return new Response('{}', { status: 404 })
  })
  const request = (path) => worker.fetch(new Request(`https://worker.example${path}`), env)
  const seed = (id) => {
    sqlite.prepare('INSERT INTO shows(id,title) VALUES(?,?)').run(id, id)
    sqlite.prepare('INSERT INTO episodes(show_id,idx,number,token) VALUES(?,?,?,?)').run(id, 0, 1, `${id}-1`)
    if (originDefault) sqlite.prepare('INSERT INTO origin_defaults(show_id,provider,label) VALUES(?,?,?)').run(id, originDefault.provider, originDefault.label)
  }
  return { request, seed, sqlite, fetchLog, resolveLog, env }
}

test('D1: 原站默认 720 官方B 时，同默认语言桶有 1080P 官方线则落 1080P 官方线，不先探 720 默认', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'bytedance', label: '高清-官方B' },
    lineOptions: [
      { provider_id: 'bytedance', label: '高清-官方B', url: 'resolve://t-b' },
      { provider_id: 'official-v', label: '1080P-官方V', url: 'resolve://t-v' },
      { provider_id: 'official-r', label: '1080P-官方R', url: 'resolve://t-r' },
    ],
  })
  f.seed('d-rule-1')
  const j = await (await f.request('/api/play?show=d-rule-1&ep=0&quality=1080')).json()
  assert.equal(j.error, undefined, JSON.stringify(j))
  assert.equal(j.line, '1080P-官方V', `应落同语言 1080P 官方线：${JSON.stringify({ line: j.line, provider: j.provider })}`)
  assert.equal(f.resolveLog.includes('t-b'), false, `不该先探 720 原站默认线 t-b：${f.resolveLog.join(',')}`)
})

test('D2: 原站默认是 720 粤语时，优先落粤语桶的 1080P 官方线，不落默认桶、英语桶也不留 720 默认', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'bytedance', label: '高清-官方B · 粤语' },
    lineOptions: [
      { provider_id: 'bytedance', label: '高清-官方B · 粤语', url: 'resolve://t-b-yue' },
      { provider_id: 'official-r', label: '1080P-官方R', url: 'resolve://t-r' },
      { provider_id: 'official-v', label: '1080P-官方V · 英语', url: 'resolve://t-en' },
      { provider_id: 'bytevod-lv2', label: '1080P-官方Z · 粤语', url: 'resolve://t-yue' },
    ],
  })
  f.seed('d-rule-2')
  const j = await (await f.request('/api/play?show=d-rule-2&ep=0&quality=1080')).json()
  assert.equal(j.error, undefined, JSON.stringify(j))
  assert.equal(j.line, '1080P-官方Z · 粤语', `应落粤语桶 1080P 官方线：${j.line}`)
  assert.equal(f.resolveLog.includes('t-b-yue'), false, `不该先探非 1080 的粤语默认线：${f.resolveLog.join(',')}`)
})

test('D3: 同语言桶没有 1080P 官方线时回退原站默认线（即使外语 1080 直链更快、前端带 quality=1080）', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'bytedance', label: '高清-官方B' },
    lineOptions: [
      { provider_id: 'official-r', label: '1080P-官方R · 英语', url: 'https://media.example/en.m3u8' },
      { provider_id: 'hongniu', label: '红牛资源', url: 'https://media.example/hn.m3u8' },
      { provider_id: 'bytedance', label: '高清-官方B', url: 'resolve://t-b-slow' },
    ],
  })
  f.seed('d-rule-3')
  const j = await (await f.request('/api/play?show=d-rule-3&ep=0&quality=1080')).json()
  assert.equal(j.error, undefined, JSON.stringify(j))
  assert.equal(j.line, '高清-官方B', `同语言桶无 1080P 官方应回退原站默认线，不能落到英语直链：${JSON.stringify({ line: j.line })}`)
})

test('D4: 无原站默认记录时沿用现有优先顺序（1080P 官方优先于 4K 海外与采集）', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'mdzy', label: '魔都1080P资源', url: 'https://media.example/mdzy.m3u8' },
      { provider_id: 'official-v', label: '1080P-官方V', url: 'resolve://t-v' },
      { provider_id: 'bytevod-cloudflare', label: '海外-官方C', url: 'resolve://t-c' },
    ],
  })
  f.seed('d-rule-4')
  const j = await (await f.request('/api/play?show=d-rule-4&ep=0')).json()
  assert.equal(j.line, '1080P-官方V', JSON.stringify({ line: j.line }))
})

test('D5: 带 preferred 时不按 D 覆盖 preferred 快路径；手选 strict 线路完全不变', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'bytedance', label: '高清-官方B' },
    lineOptions: [
      { provider_id: 'bytedance', label: '高清-官方B', url: 'resolve://t-b' },
      { provider_id: 'official-v', label: '1080P-官方V', url: 'resolve://t-v' },
      { provider_id: 'official-r', label: '1080P-官方R', url: 'resolve://t-r' },
    ],
  })
  f.seed('d-rule-5')
  const p = await (await f.request('/api/play?show=d-rule-5&ep=0&preferred=official-r')).json()
  assert.equal(p.line, '1080P-官方R', `preferred 应走自己的快路径：${p.line}`)

  const m = await (await f.request('/api/play?show=d-rule-5&ep=0&line=bytedance%7C%E9%AB%98%E6%B8%85-%E5%AE%98%E6%96%B9B&strict=1')).json()
  assert.equal(m.line, '高清-官方B', `手选 strict 不变：${m.line}`)
})


test('D6: 落盘直链缓存同时有 720 原站默认与同语言 1080P 官方时，不返回 720 默认缓存（审核返工 1a）', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'bytedance', label: '高清-官方B' },
    lineOptions: [],
  })
  f.seed('d-cache-720')
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?,?,datetime('now'))")
    .run('d-cache-720', 0, 'bytedance', '高清-官方B', 'https://media.example/cached-b.m3u8', 'hls', 720, 'ok')
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?,?,datetime('now'))")
    .run('d-cache-720', 0, 'official-v', '1080P-官方V', 'https://media.example/cached-v.m3u8', 'hls', 1080, 'ok')
  const j = await (await f.request('/api/play?show=d-cache-720&ep=0&quality=1080')).json()
  assert.equal(j.error, undefined, JSON.stringify(j))
  assert.equal(j.line, '1080P-官方V', `缓存里已有同语言 1080P 官方时不该选 720 默认：${JSON.stringify({ line: j.line, provider: j.provider })}`)
})

test('D7: 冷路径原站默认是 720 直链、同桶无 1080P 官方时，不被 quality=1080 门槛挤给外语 1080 线（审核返工 1b）', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'bytedance', label: '高清-官方B' },
    lineOptions: [
      { provider_id: 'bytedance', label: '高清-官方B', url: 'https://media.example/od-720.m3u8' },
      { provider_id: 'official-r', label: '1080P-官方R · 英语', url: 'https://media.example/en1080.m3u8' },
      { provider_id: 'hongniu', label: '红牛资源', url: 'https://media.example/hn.m3u8' },
    ],
  })
  f.seed('d-od720-direct')
  const j = await (await f.request('/api/play?show=d-od720-direct&ep=0&quality=1080')).json()
  assert.equal(j.error, undefined, JSON.stringify(j))
  assert.equal(j.line, '高清-官方B', `720 直链原站默认在桶内无 1080P 官方时应回退它，不落外语线：${JSON.stringify({ line: j.line, provider: j.provider })}`)
})


test('D8: 落盘缓存中同桶 1080P 官方实测 quality=816、外语线实测 1080 时，仍选同语言桶 1080P 官方（审核返工 3）', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'bytedance', label: '高清-官方B' },
    lineOptions: [],
  })
  f.seed('d-cache-lang-q')
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?,?,datetime('now'))")
    .run('d-cache-lang-q', 0, 'bytedance', '高清-官方B', 'https://media.example/d8-b.m3u8', 'hls', 720, 'ok')
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?,?,datetime('now'))")
    .run('d-cache-lang-q', 0, 'official-v', '1080P-官方V', 'https://media.example/d8-v.m3u8', 'hls', 816, 'ok')
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?,?,datetime('now'))")
    .run('d-cache-lang-q', 0, 'official-r', '1080P-官方R · 英语', 'https://media.example/d8-en.m3u8', 'hls', 1080, 'ok')
  const j = await (await f.request('/api/play?show=d-cache-lang-q&ep=0')).json()
  assert.equal(j.error, undefined, JSON.stringify(j))
  assert.equal(j.provider, 'official-v', `同桶 1080P 官方（实测 816）应优先于外语实测 1080：${JSON.stringify({ line: j.line, provider: j.provider })}`)
})

test('D9a: 原站默认本身是 1080P 官方时，缓存里其它 checked_at 更新的同语言 1080P 官方不能抢占它（审核返工）', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'official-v', label: '1080P-官方V' },
    lineOptions: [],
  })
  f.seed('d-cache-od1080')
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?, 'ok', datetime('now','-3 minutes'))").run('d-cache-od1080', 0, 'official-v', '1080P-官方V', 'https://media.example/odv.m3u8', 'hls', 1080)
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?, 'ok', datetime('now','-1 minutes'))").run('d-cache-od1080', 0, 'official-r', '1080P-官方R', 'https://media.example/odr.m3u8', 'hls', 1080)
  let d1Queries = 0
  const origPrepare = f.env.DB.prepare.bind(f.env.DB)
  f.env.DB.prepare = (sql) => { d1Queries++; return origPrepare(sql) }
  try {
    const j = await (await f.request('/api/play?show=d-cache-od1080&ep=0')).json()
    assert.equal(j.error, undefined, JSON.stringify(j))
    assert.equal(j.provider, 'official-v', `原站默认 1080 官方应保留优先，不被更新时间新的同档线抢占：${JSON.stringify({ line: j.line, provider: j.provider })}`)
    assert.ok(d1Queries <= 4, `D9a 命中快取路径 D1 查询不能超过 4 次，实际 ${d1Queries}`)
  } finally {
    f.env.DB.prepare = origPrepare
  }
})

test('D9b: 原站默认 720 时，多条同桶 1080P 官方缓存按历史成功率选，而不是按 checked_at 最新选（审核返工）', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'bytedance', label: '高清-官方B' },
    lineOptions: [],
  })
  f.seed('d-cache-rate')
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?, 'ok', datetime('now'))").run('d-cache-rate', 0, 'bytedance', '高清-官方B', 'https://media.example/rb.m3u8', 'hls', 720)
  // official-r 成功率 95% 但 checked_at 更旧；official-v 成功率 25% 但 checked_at 更新
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?, 'ok', datetime('now','-3 minutes'))").run('d-cache-rate', 0, 'official-r', '1080P-官方R', 'https://media.example/rr.m3u8', 'hls', 1080)
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?, 'ok', datetime('now','-1 minutes'))").run('d-cache-rate', 0, 'official-v', '1080P-官方V', 'https://media.example/rv.m3u8', 'hls', 1080)
  f.sqlite.prepare("INSERT INTO provider_playback_stats(show_id,provider,successes,failures) VALUES(?,?,?,?)").run('d-cache-rate', 'official-r', 19, 1)
  f.sqlite.prepare("INSERT INTO provider_playback_stats(show_id,provider,successes,failures) VALUES(?,?,?,?)").run('d-cache-rate', 'official-v', 5, 15)
  let d1Queries = 0
  const origPrepare = f.env.DB.prepare.bind(f.env.DB)
  f.env.DB.prepare = (sql) => { d1Queries++; return origPrepare(sql) }
  try {
    const j = await (await f.request('/api/play?show=d-cache-rate&ep=0')).json()
    assert.equal(j.error, undefined, JSON.stringify(j))
    assert.equal(j.provider, 'official-r', `应按历史成功率选 official-r 而不是 checked_at 最新的 official-v：${JSON.stringify({ line: j.line, provider: j.provider })}`)
    assert.ok(d1Queries <= 4, `D9b 命中快取路径 D1 查询不能超过 4 次，实际 ${d1Queries}`)
  } finally {
    f.env.DB.prepare = origPrepare
  }
})
