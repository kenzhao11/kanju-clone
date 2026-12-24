import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { AVATAR_IDS, AVATAR_PRESETS, DEFAULT_AVATAR_ID, avatarDataUri, avatarPickerHTML, currentAvatarId, isAvatarId } from '../src/avatars.js'
import { deleteDownloadItem, recordKeyForFile } from '../src/download-delete.js'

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
  assert.match(mine, /deleteDownloadItem/)
  assert.match(mine, /async function deleteDownload\(item\)/)
  assert.match(mine, /data-dl-delete="\$\{index\}"/, '每个下载条目都要有删除按钮')
  assert.match(mine, /class="mine-download-delete"/)
  assert.match(mine, /window\.confirm\(/)
  assert.match(mine, /removeEntry\(item\.fileName\)/, '删除本地目录里的已下载文件')
  assert.match(mine, /file\.handle !== result\.removedHandle/, '删除后只从本地列表移除选中的文件')
  assert.match(mine, /await removeDownloadRecord\(key\)/, '同步删除 IndexedDB 下载记录')
  assert.doesNotMatch(mine, /record\.fileName && record\.fileName === item\.fileName/, '不得按同名文件清除其他下载记录')
  assert.match(css, /\.mine-download-row\s*\{/)
  assert.match(css, /\.mine-download-delete\s*\{/)
  assert.match(css, /\.mine-download-delete:hover/)
})

test('删除回归：权限不足或找不到目录时保留条目和文件，不删除下载记录', async () => {
  const calls = { removeFile: 0, removeRecord: 0 }
  const recordOnlyDone = { key: 'show-1:0', title: '影片A', fileName: '影片A 第1集.mp4', status: 'done' }
  const records = [recordOnlyDone]
  const deps = {
    records,
    files: [],
    ensureWritePermission: async () => false,
    removeLocalFile: async () => { calls.removeFile++; return { ok: true } },
    rescanFiles: async () => [{ name: '影片A 第1集.mp4', handle: { name: 'h1' }, parent: {}, size: 10 }],
    removeRecord: async () => { calls.removeRecord++; return true },
  }

  const noDir = await deleteDownloadItem(recordOnlyDone, { ...deps, hasDirectory: false })
  assert.equal(noDir.ok, false)
  assert.equal(noDir.stage, 'directory')
  assert.equal(noDir.recordRemoved, false)
  assert.equal(noDir.fileRemoved, false)
  assert.equal(calls.removeFile, 0)
  assert.equal(calls.removeRecord, 0, '找不到下载目录时不能把记录删掉让文件重新冒出来')

  const noPerm = await deleteDownloadItem(recordOnlyDone, { ...deps, hasDirectory: true })
  assert.equal(noPerm.ok, false)
  assert.equal(noPerm.stage, 'permission')
  assert.equal(noPerm.recordRemoved, false)
  assert.equal(noPerm.fileRemoved, false)
  assert.equal(calls.removeFile, 0)
  assert.equal(calls.removeRecord, 0, '重新打开页面权限待授权/被拒时，未删文件不能删记录')

  const withHandle = { ...recordOnlyDone, handle: { name: 'h1' }, parent: {} }
  const denied = await deleteDownloadItem(withHandle, { ...deps, hasDirectory: true })
  assert.equal(denied.ok, false)
  assert.equal(denied.stage, 'permission')
  assert.equal(calls.removeRecord, 0)

  calls.removeFile = 0
  calls.removeRecord = 0
  const allowed = await deleteDownloadItem(recordOnlyDone, {
    ...deps,
    hasDirectory: true,
    ensureWritePermission: async () => true,
  })
  assert.equal(allowed.ok, true)
  assert.equal(allowed.fileRemoved, true)
  assert.equal(allowed.recordRemoved, true)
  assert.equal(calls.removeFile, 1)
  assert.equal(calls.removeRecord, 1)
})

test('删除回归：同名文件/同名记录只处理当前选中项，无法确定归属时拒绝删除', async () => {
  const records = [
    { key: 'showA:0', fileName: '第1集.mp4', status: 'done' },
    { key: 'showB:0', fileName: '第1集.mp4', status: 'done' },
  ]
  const files = [
    { name: '第1集.mp4', handle: { name: 'hA' }, parent: { id: 'pA' }, size: 1 },
    { name: '第1集.mp4', handle: { name: 'hB' }, parent: { id: 'pB' }, size: 2 },
  ]
  assert.equal(recordKeyForFile(files[0], files, records), 'showA:0')
  assert.equal(recordKeyForFile(files[1], files, records), 'showB:0')

  const calls = { removedFiles: [], removedRecords: [] }
  const baseDeps = {
    records,
    hasDirectory: true,
    ensureWritePermission: async () => true,
    removeLocalFile: async (target) => { calls.removedFiles.push(target.fileName); return { ok: true } },
    rescanFiles: async () => files,
    removeRecord: async (key) => { calls.removedRecords.push(key); return true },
  }

  const multi = await deleteDownloadItem({ key: 'showB:0', fileName: '第1集.mp4', status: 'done' }, { ...baseDeps, files: [] })
  assert.equal(multi.ok, false)
  assert.equal(multi.stage, 'ambiguous')
  assert.equal(calls.removedFiles.length, 0)
  assert.equal(calls.removedRecords.length, 0, '多个同名文件时不清任何记录')

  const mappedOther = await deleteDownloadItem({ key: 'showB:0', fileName: '第1集.mp4', status: 'done' }, {
    ...baseDeps,
    files: [],
    rescanFiles: async () => [files[0]],
  })
  assert.equal(mappedOther.ok, false)
  assert.equal(mappedOther.stage, 'ambiguous')
  assert.equal(calls.removedFiles.length, 0)
  assert.equal(calls.removedRecords.length, 0, '同名文件归属另一条记录时不能误删')

  const single = await deleteDownloadItem({
    key: 'showA:0', fileName: '第1集.mp4', status: 'done',
    handle: files[0].handle, parent: files[0].parent,
  }, { ...baseDeps, files })
  assert.equal(single.ok, true)
  assert.equal(single.removedHandle, files[0].handle)
  assert.deepEqual(calls.removedRecords, ['showA:0'], '只删除当前选中条目的记录，不清掉同名 showB')
  assert.equal(calls.removedRecords.includes('showB:0'), false)
})

test('删除回归：IndexedDB 记录删除返回 false 时不算成功，刷新后记录不会假消失', async () => {
  const pending = { key: 'show-2:0', title: '影片B', status: 'pending' }
  const failed = await deleteDownloadItem(pending, {
    records: [pending], hasDirectory: false, removeRecord: async () => false,
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.stage, 'record')
  assert.equal(failed.recordRemoved, false)
  assert.equal(failed.fileRemoved, false)

  const withFile = { key: 'show-3:0', title: '影片C', status: 'done', fileName: '第1集.mp4', handle: { name: 'h1' }, parent: {} }
  const partial = await deleteDownloadItem(withFile, {
    records: [withFile],
    files: [{ name: '第1集.mp4', handle: withFile.handle, parent: withFile.parent }],
    hasDirectory: true,
    ensureWritePermission: async () => true,
    removeLocalFile: async () => ({ ok: true }),
    removeRecord: async () => false,
  })
  assert.equal(partial.ok, false)
  assert.equal(partial.stage, 'record')
  assert.equal(partial.fileRemoved, true)
  assert.equal(partial.recordRemoved, false)
  assert.equal(partial.removedHandle, withFile.handle, '本地文件删了但记录没删成时，界面保留记录并可重试')
})

test('removeDownloadRecord 写入失败返回 false，不吞掉存储错误', async () => {
  const prev = globalThis.indexedDB
  let failPut = true
  const store = new Map()
  globalThis.indexedDB = {
    open() {
      const req = {}
      setTimeout(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          transaction() {
            const tx = {}
            tx.objectStore = () => ({
              get(key) {
                const r = {}
                setTimeout(() => { r.result = store.get(key); r.onsuccess?.(); tx.oncomplete?.() }, 0)
                return r
              },
              put(value, key) {
                const r = {}
                setTimeout(() => {
                  if (failPut) {
                    tx.error = new Error('quota exceeded')
                    tx.onerror?.()
                  } else {
                    store.set(key, value)
                    r.onsuccess?.()
                    tx.oncomplete?.()
                  }
                }, 0)
                return r
              },
            })
            return tx
          },
          close() {},
        }
        req.onsuccess?.()
      }, 0)
      return req
    },
  }
  try {
    store.set('records', [{ key: 'a' }])
    const mod = await import('../src/download-store.js')
    const result = await mod.removeDownloadRecord('a')
    assert.equal(result, false)
    const okResult = await Promise.resolve(mod.setSaved('records', [{ key: 'b' }]))
    assert.equal(okResult, false)
    failPut = false
    const removed = await mod.removeDownloadRecord('a')
    assert.equal(removed, true)
    assert.deepEqual(store.get('records'), [])
  } finally {
    if (prev === undefined) delete globalThis.indexedDB
    else globalThis.indexedDB = prev
  }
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
