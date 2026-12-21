import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const env = {
    KJ_SECRET: 'test-only',
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              first: async () => sqlite.prepare(sql).get(...args),
              all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
              run: async () => ({ meta: sqlite.prepare(sql).run(...args) }),
            }
          },
        }
      },
    },
  }
  t.after(() => sqlite.close())
  const request = (path, options) => worker.fetch(new Request(`https://worker.example${path}`, options), env)
  const login = async (id = 'user-1') => {
    const token = `test-session-${id}`.padEnd(43, 'T')
    const tokenHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
    const hash = [...new Uint8Array(tokenHash)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    sqlite.prepare('INSERT INTO users(id,username,normalized_username,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, id, id, 'placeholder', Date.now(), Date.now())
    sqlite.prepare('INSERT INTO auth_sessions(token_hash,user_id,created_at,expires_at,last_seen_at) VALUES(?,?,?,?,?)').run(hash, id, Date.now(), Date.now() + 3_600_000, Date.now())
    return { authorization: `Bearer ${token}` }
  }
  sqlite.prepare('INSERT INTO shows(id,title) VALUES(?,?)').run('demo', '示例剧')
  return { request, sqlite, login }
}

const jsonHeaders = { 'content-type': 'application/json' }

test('anonymous GET of /api/progress is rejected for explicit and default devices', async (t) => {
  const { request } = fixture(t)
  for (const path of ['/api/progress', '/api/progress?device=web', '/api/progress?device=victim-device']) {
    const res = await request(path)
    assert.equal(res.status, 401, path)
    assert.deepEqual(await res.json(), { error: '请先登录' })
  }
})

test('anonymous POST to /api/progress cannot overwrite progress or write the shared web default', async (t) => {
  const { request, sqlite } = fixture(t)
  for (const body of [
    { device: 'web', showId: 'demo', idx: 1, position: 10, duration: 100 },
    { device: 'victim-device', showId: 'demo', idx: 2, position: 20, duration: 100 },
    { showId: 'demo', idx: 3, position: 30, duration: 100 },
  ]) {
    const res = await request('/api/progress', { method: 'POST', headers: jsonHeaders, body: JSON.stringify(body) })
    assert.equal(res.status, 401)
    assert.deepEqual(await res.json(), { error: '请先登录' })
  }
  assert.equal(sqlite.prepare('SELECT count(*) n FROM progress').get().n, 0)
})

test('logged-in progress read and write keeps working', async (t) => {
  const { request, login } = fixture(t)
  const headers = await login()
  const saved = await request('/api/progress', {
    method: 'PUT',
    headers: { ...jsonHeaders, ...headers },
    body: JSON.stringify({ showId: 'demo', idx: 4, position: 321.5, duration: 2400 }),
  })
  assert.equal(saved.status, 200)
  assert.deepEqual(await saved.json(), { ok: true })
  const res = await request('/api/progress?show=demo&limit=10', { headers })
  assert.equal(res.status, 200)
  const data = await res.json()
  assert.equal(data.object, 'progress')
  assert.equal(data.items.length, 1)
  assert.equal(data.items[0].showId, 'demo')
  assert.equal(data.items[0].idx, 4)
  assert.equal(data.items[0].position, 321.5)
  assert.equal(data.items[0].duration, 2400)
})

test('logged-in /api/user/progress remains available', async (t) => {
  const { request, login } = fixture(t)
  const headers = await login()
  const saved = await request('/api/user/progress', {
    method: 'PUT',
    headers: { ...jsonHeaders, ...headers },
    body: JSON.stringify({ showId: 'demo', idx: 5, position: 88 }),
  })
  assert.equal(saved.status, 200)
  const res = await request('/api/user/progress?show=demo', { headers })
  assert.equal(res.status, 200)
  const data = await res.json()
  assert.equal(data.items.length, 1)
  assert.equal(data.items[0].idx, 5)
})
