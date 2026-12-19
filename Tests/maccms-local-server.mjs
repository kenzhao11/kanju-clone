// 本地验收用：同一份 Worker 代码 + 本地 SQLite，监听 8867，供 curl 调用。
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const sqlite = new DatabaseSync(':memory:')
sqlite.exec(schema)
const now = new Date().toISOString()

function show(id, title, kind, count = 0) {
  sqlite.prepare(`INSERT INTO shows(id,title,year,content_kind,poster,remarks,area,language,actors,directors,description,genres,episode_count,heat_value,updated_at,synced_at,fetched_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, title, 2024, kind, `https://img.example/${id}.jpg`, count ? `全${count}集` : '更新中',
    '中国大陆', '国语', '["演员甲","演员乙"]', '["导演甲"]', `简介-${title}`, '["剧情"]',
    count, 100, now, now, now
  )
  sqlite.prepare("INSERT OR REPLACE INTO meta(key,value,updated_at) VALUES(?,?,datetime('now'))").run(`episodes_synced_at:${id}`, now)
}
function episode(showId, idx, number, title = `第${number}集`) {
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)').run(showId, idx, number, title, `token-${showId}-${idx}`)
}
function source(showId, ep, provider, label, kind, url, quality = null) {
  sqlite.prepare(`INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,segments,duration,quality,status,checked_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(showId, ep, provider, label, url, kind, null, null, quality, 'ok', now)
}

for (let i = 0; i < 61; i++) show(`tv-${i}`, i === 0 ? '三体' : `剧集${i}`, i % 2 ? 'short_drama' : 'series')
show('movie-1', '目标电影', 'movie')
show('anime-1', '仙逆', 'anime')
show('variety-1', '喜人奇妙夜', 'variety')
show('av_san', '三体', 'series', 2)
episode('av_san', 0, 1)
episode('av_san', 1, 2)
source('av_san', 0, 'bytevod-lv3', '1080P-官方S', 'mp4', 'https://media.example/san-1080-1.mp4', 1080)
source('av_san', 1, 'bytevod-lv3', '1080P-官方S', 'mp4', 'https://media.example/san-1080-2.mp4', 1080)
source('av_san', 0, 'hongniu', '红牛资源', 'hls', 'https://media.example/san-hongniu-1.m3u8')
sqlite.prepare("INSERT INTO origin_defaults(show_id,provider,label,ep_idx,ep_label) VALUES('av_san','hongniu','红牛资源',0,'第1集')").run()

const env = {
  TVBOX_KEY: 'local-key',
  KJ_SECRET: 'local-secret',
  CN_RELAY_URL: 'https://relay.example',
  CN_RELAY_KEY: 'relay-secret',
  DB: {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            first: async () => sqlite.prepare(sql).get(...args) ?? null,
            all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
            run: async () => {
              const result = sqlite.prepare(sql).run(...args)
              return { meta: { changes: result.changes } }
            },
          }
        },
      }
    },
  },
}

globalThis.fetch = async (input) => {
  console.error('UNEXPECTED_UPSTREAM ' + String(input))
  throw new Error('unexpected upstream fetch')
}

const server = http.createServer(async (req, res) => {
  try {
    const request = new Request(`http://127.0.0.1:8867${req.url}`, { method: req.method, headers: req.headers })
    const response = await worker.fetch(request, env, { waitUntil() {} })
    res.statusCode = response.status
    response.headers.forEach((value, key) => res.setHeader(key, value))
    res.end(Buffer.from(await response.arrayBuffer()))
  } catch (error) {
    res.statusCode = 500
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ error: String(error.message || error) }))
  }
})

server.listen(8867, '127.0.0.1', () => console.log('maccms local ready 8867'))