import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { AVATAR_IDS, AVATAR_PRESETS, DEFAULT_AVATAR_ID, avatarDataUri, avatarPickerHTML, currentAvatarId, isAvatarId } from '../src/avatars.js'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')

test('账户头像：10 个卡通可爱头像，全部是本地 SVG 且 id 唯一', () => {
  assert.equal(AVATAR_PRESETS.length, 10)
  assert.equal(AVATAR_IDS.length, 10)
  assert.equal(new Set(AVATAR_IDS).size, 10)
  assert.equal(AVATAR_IDS.includes(DEFAULT_AVATAR_ID), true)
  for (const id of AVATAR_IDS) {
    assert.equal(isAvatarId(id), true)
    const uri = avatarDataUri(id)
    assert.match(uri, /^data:image\/svg\+xml;charset=utf-8,/)
    const svg = decodeURIComponent(uri.split(',').slice(1).join(','))
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 96 96">/)
    assert.doesNotMatch(svg, /https?:\/\/(?!www\.w3\.org)/, '头像不依赖外部图片')
    assert.doesNotMatch(svg, /Gradient|stop-color/, '头像不使用渐变')
  }
  assert.equal(currentAvatarId(null), DEFAULT_AVATAR_ID)
  assert.equal(currentAvatarId({ avatar: 'frog' }), 'frog')
  assert.equal(currentAvatarId({ avatar: 'not-exist' }), DEFAULT_AVATAR_ID)
  const picker = avatarPickerHTML('panda')
  assert.equal((picker.match(/data-avatar-pick="/g) || []).length, 10)
  assert.match(picker, /data-avatar-pick="panda" aria-pressed="true"/)
})

test('账户资料页接入 10 个头像选择入口，我的页可打开换头像，更新后刷新全部头像', () => {
  const settings = read('src/settings-panel.js')
  const shell = read('src/shell.js')
  const mine = read('src/pages/mine.js')
  assert.match(settings, /data-avatar-picker/)
  assert.match(settings, /avatarPickerHTML\(/)
  assert.match(settings, /closest\('\[data-avatar-pick\]'\)/)
  assert.match(settings, /saveAccountAvatar\(/)
  assert.match(settings, /section === 'account'[\s\S]*?showPage\(section\)/, '支持从我的页直接打开个人资料换头像')
  assert.match(shell, /data-avatar src=/)
  assert.match(shell, /export function refreshAvatarUI\(/)
  assert.match(mine, /id="mineAvatarEdit"/)
  assert.match(mine, /openSettings\(\{ section: 'account' \}\)/)
})

test('我的下载：每条有删除按钮，删除时同步移除本地文件与下载记录', () => {
  const mine = read('src/pages/mine.js')
  const css = read('src/styles-premium.css')
  assert.match(mine, /removeDownloadRecord/)
  assert.match(mine, /async function deleteDownload\(item\)/)
  assert.match(mine, /data-dl-delete="\$\{index\}"/, '每个下载条目都要有删除按钮')
  assert.match(mine, /class="mine-download-delete"/)
  assert.match(mine, /window\.confirm\(/)
  assert.match(mine, /removeEntry\(item\.fileName\)/, '删除本地目录里的已下载文件')
  assert.match(mine, /file\.handle !== item\.handle/, '删除后从本地列表移除，不再显示')
  assert.match(mine, /await removeDownloadRecord\(key\)/, '同步删除 IndexedDB 下载记录')
  assert.match(css, /\.mine-download-row\s*\{/)
  assert.match(css, /\.mine-download-delete\s*\{/)
  assert.match(css, /\.mine-download-delete:hover/)
})

test('D1 schema / migrate-v14 增加 users.avatar，头像接口只接受 10 个白名单 id', async (t) => {
  const schema = read('worker/api/schema.sql')
  assert.match(schema, /avatar TEXT NOT NULL DEFAULT ''/)
  const migrate = read('worker/api/migrate-v14.sql')
  assert.match(migrate, /ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''/)

  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  t.after(() => sqlite.close())
  const env = {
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
  const request = (path, options) => worker.fetch(new Request(`https://zhuiju.dpdns.org${path}`, options), env, { waitUntil() {} })
  const reg = await request('/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'avatar_tester', password: 'password123' }),
  })
  assert.equal(reg.status, 201)
  const data = await reg.json()
  assert.equal(data.user.avatar, '')
  const auth = { authorization: `Bearer ${data.token}` }

  const bad = await request('/api/auth/avatar', {
    method: 'PUT',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ avatar: 'evil' }),
  })
  assert.equal(bad.status, 400)

  const ok = await request('/api/auth/avatar', {
    method: 'PUT',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ avatar: 'penguin' }),
  })
  assert.equal(ok.status, 200)
  assert.equal((await ok.json()).user.avatar, 'penguin')

  const me = await request('/api/auth/me', { headers: auth })
  assert.equal(me.status, 200)
  assert.equal((await me.json()).user.avatar, 'penguin')

  const login = await request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'avatar_tester', password: 'password123' }),
  })
  assert.equal(login.status, 200)
  assert.equal((await login.json()).user.avatar, 'penguin')
})
