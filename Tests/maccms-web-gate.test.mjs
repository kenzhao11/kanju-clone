import assert from 'node:assert/strict'
import test from 'node:test'
import webWorker from '../cloud/web/src/index.js'

function fixture(t) {
  const forwarded = []
  const env = {
    TVBOX_KEY: 'tv-secret',
    SITE_PASSWORD: 'site-secret',
    COOKIE_SECRET: 'cookie-secret',
    API: {
      async fetch(request) {
        const url = new URL(request.url)
        forwarded.push(url.pathname + url.search)
        return new Response(JSON.stringify({ ok: true, path: url.pathname }), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        })
      },
    },
    ASSETS: {
      async fetch() {
        throw new Error('assets must not be reached for /tv/')
      },
    },
  }
  const request = (path, init) => webWorker.fetch(new Request(`https://zhuiju.dpdns.org${path}`, init), env)
  return { request, forwarded, env }
}

test('valid /tv key bypasses the cookie gate and forwards to the API worker', async (t) => {
  const { request, forwarded } = fixture(t)
  const response = await request('/tv/tv-secret/api.php/provide/vod?ac=list')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.deepEqual(await response.json(), { ok: true, path: '/tv/tv-secret/api.php/provide/vod' })
  assert.deepEqual(forwarded, ['/tv/tv-secret/api.php/provide/vod?ac=list'])

  const config = await request('/tv/tv-secret/tvbox.json')
  assert.equal(config.status, 200)
  assert.equal(forwarded.at(-1), '/tv/tv-secret/tvbox.json')
})

test('wrong key returns 401 without forwarding or disclosing endpoint data', async (t) => {
  const { request, forwarded } = fixture(t)
  for (const path of [
    '/tv/wrong/api.php/provide/vod?ac=list',
    '/tv/wrong/tvbox.json',
    '/tv/wrong/play/show-1/0/default.m3u8',
  ]) {
    const response = await request(path)
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: 'unauthorized' })
  }
  assert.deepEqual(forwarded, [])
})

test('missing key and non-GET methods are rejected before forwarding', async (t) => {
  const { request, forwarded } = fixture(t)
  const missingTvbox = await request('/tv//tvbox.json')
  assert.equal(missingTvbox.status, 401)
  assert.deepEqual(await missingTvbox.json(), { error: 'unauthorized' })
  assert.equal((await request('/tv/tv-secret/api.php/provide/vod', { method: 'POST' })).status, 405)
  assert.equal((await request('/tv/tv-secret/tvbox.json', { method: 'POST' })).status, 405)
  assert.deepEqual(forwarded, [])
})

test('/tv forwarding failure returns a fixed error without echoing the key or URL', async (t) => {
  const { request, env } = fixture(t)
  env.API.fetch = async (upstream) => {
    throw new Error(`fetch failed for ${upstream.url}`)
  }
  for (const path of ['/tv/tv-secret/api.php/provide/vod?ac=list', '/tv/tv-secret/play/show-1/0/default.m3u8']) {
    const response = await request(path)
    assert.equal(response.status, 502)
    const text = await response.text()
    assert.equal(text.includes('tv-secret'), false, text)
    assert.equal(text.includes('/tv/'), false, text)
    assert.deepEqual(JSON.parse(text), { error: 'upstream_unreachable' })
  }
})