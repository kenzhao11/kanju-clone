import assert from 'node:assert/strict'
import test from 'node:test'
import webWorker from '../cloud/web/src/index.js'

const PASSWORD = 'test-site-password'

function fixture() {
  const env = {
    TVBOX_KEY: 'tv-secret',
    SITE_PASSWORD: PASSWORD,
    COOKIE_SECRET: 'cookie-secret',
    RL: {
      values: new Map(),
      async get(key) { return this.values.get(key) ?? null },
      async put(key, value) { this.values.set(key, JSON.parse(value)) },
    },
    API: {
      async fetch(request) {
        const url = new URL(request.url)
        return new Response(JSON.stringify({ ok: true, path: url.pathname }), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        })
      },
    },
    ASSETS: {
      async fetch() {
        return new Response('<!doctype html><html><head><title>阿噗影视</title></head><body>app</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      },
    },
  }
  const request = (path, init) => webWorker.fetch(new Request(`https://zhuiju.dpdns.org${path}`, init), env)
  return { request }
}

async function loginCookie(request) {
  const form = new URLSearchParams({ password: PASSWORD, next: '/' })
  const res = await request('/__login', { method: 'POST', body: form })
  assert.equal(res.status, 302)
  return res.headers.get('set-cookie').split(';')[0]
}

test('首页（未登录）是可收录品牌介绍页，不再是 noindex 密码页', async () => {
  const { request } = fixture()
  const res = await request('/')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-robots-tag'), null)
  const html = await res.text()
  assert.match(html, /<title>阿噗影视<\/title>/)
  assert.match(html, /<meta name="description" content="[^"]+">/)
  assert.match(html, /<meta property="og:title" content="阿噗影视">/)
  assert.match(html, /<meta property="og:description" content="[^"]+">/)
  assert.match(html, /<meta property="og:image" content="https:\/\/zhuiju\.dpdns\.org\/[^"]+">/)
  assert.match(html, /<meta name="google-site-verification" content="GPkdTBr6IdbsCa77NwXzMrcbnKIlyF5CWbbfJNkzvbg">/)
  assert.match(html, /<meta name="msvalidate\.01" content="94BB406E4BE8CD924AF9C186FF10F1CE">/)
  assert.match(html, /type="password"/)
  assert.match(html, /iOS 与安卓/)
  assert.doesNotMatch(html, /noindex/i)
  for (const banned of ['免费看', '盗版', '全网影视']) assert.ok(!html.includes(banned))
})

test('内页未登录仍要求密码，且带 X-Robots-Tag: noindex', async () => {
  const { request } = fixture()
  const res = await request('/player/?id=demo')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('x-robots-tag') || '', /noindex/)
  const html = await res.text()
  assert.match(html, /<meta name="robots" content="noindex,nofollow">/)
  assert.match(html, /name="password"/)
})

test('登录后的页面和 /api/* 仍受密码保护并带 noindex', async () => {
  const { request } = fixture()
  const unauthApi = await request('/api/list')
  assert.equal(unauthApi.status, 401)
  assert.match(unauthApi.headers.get('x-robots-tag') || '', /noindex/)

  const cookie = await loginCookie(request)
  const home = await request('/', { headers: { cookie } })
  assert.equal(home.status, 200)
  assert.match(home.headers.get('x-robots-tag') || '', /noindex/)
  assert.match(await home.text(), /app/)
})

test('robots.txt 与 sitemap.xml 只开放首页', async () => {
  const { request } = fixture()
  const robots = await request('/robots.txt')
  assert.equal(robots.status, 200)
  assert.match(robots.headers.get('content-type') || '', /text\/plain/)
  assert.equal(
    (await robots.text()).trim(),
    'User-agent: *\nAllow: /$\nDisallow: /\nSitemap: https://zhuiju.dpdns.org/sitemap.xml',
  )

  const sitemap = await request('/sitemap.xml')
  assert.equal(sitemap.status, 200)
  assert.match(sitemap.headers.get('content-type') || '', /xml/)
  const xml = await sitemap.text()
  assert.match(xml, /<loc>https:\/\/zhuiju\.dpdns\.org\/<\/loc>/)
  assert.equal((xml.match(/<loc>/g) || []).length, 1)
})
