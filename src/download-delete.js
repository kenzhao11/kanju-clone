// 「我的下载」删除流程（纯逻辑，便于回归测试）：
// 1. 记录里有 fileName 但当前没有文件句柄（权限待授权/被拒/重开页面）时，先要求读写权限并重扫目录；
// 2. 同名文件/同名记录只处理当前选中的那一条，无法确定归属时拒绝删除；
// 3. IndexedDB 记录删除返回 false 时不能当成功，本地文件已删则保留记录并提示重试。

export function recordKeyForFile(file, files, records) {
  const name = String(file?.name || '')
  if (!name) return ''
  const sameFiles = (files || []).filter((item) => item?.name === name)
  if (sameFiles.length !== 1) return ''
  const sameRecords = (records || []).filter((record) => record?.fileName === name)
  if (sameRecords.length !== 1) return ''
  return sameRecords[0].key || ''
}

// 删除专用全量扫描：不能复用列表的 50 项上限/2 层深度，也不能把扫描异常当成空目录。
export async function findVideoFilesByName(dirHandle, fileName) {
  if (!dirHandle || typeof dirHandle.entries !== 'function') throw new Error('directory_unavailable')
  const matches = []
  async function walk(dir) {
    for await (const [name, handle] of dir.entries()) {
      if (!handle) continue
      if (handle.kind === 'file' && name === fileName) {
        let size = 0
        try { size = (await handle.getFile()).size } catch {}
        matches.push({ name, handle, parent: dir, size })
      } else if (handle.kind === 'directory') {
        await walk(handle)
      }
    }
  }
  await walk(dirHandle)
  return matches
}

export async function deleteDownloadItem(item, {
  records = [],
  files = [],
  hasDirectory = false,
  ensureWritePermission = async () => true,
  removeLocalFile = async () => ({ ok: true }),
  rescanFiles = async () => files,
  removeRecord = async () => true,
} = {}) {
  if (!item) return { ok: false, stage: 'invalid', isRecord: false, fileRemoved: false, recordRemoved: false }
  const isRecord = !!item.key && records.some((r) => r.key === item.key)
  const needsFile = !!item.handle || (isRecord && item.status === 'done' && !!item.fileName)
  let target = null
  let workingFiles = files
  let rescanned = false

  if (isRecord && item.fileName && records.filter((r) => r.fileName === item.fileName).length > 1) {
    return { ok: false, stage: 'ambiguous', isRecord, fileRemoved: false, recordRemoved: false }
  }

  if (needsFile) {
    if (item.handle) {
      target = { handle: item.handle, parent: item.parent || null, fileName: item.fileName || item.handle.name || '' }
      if (hasDirectory) {
        const allowed = await ensureWritePermission().catch(() => false)
        if (!allowed) return { ok: false, stage: 'permission', isRecord, fileRemoved: false, recordRemoved: false }
      }
    } else {
      if (!hasDirectory) return { ok: false, stage: 'directory', isRecord, fileRemoved: false, recordRemoved: false }
      const allowed = await ensureWritePermission().catch(() => false)
      if (!allowed) return { ok: false, stage: 'permission', isRecord, fileRemoved: false, recordRemoved: false }
      let scanned
      try {
        scanned = await rescanFiles()
      } catch (error) {
        return {
          ok: false, stage: 'scan', error: error?.message || 'scan_failed', isRecord,
          fileRemoved: false, recordRemoved: false,
        }
      }
      if (!Array.isArray(scanned)) {
        return { ok: false, stage: 'scan', error: 'scan_failed', isRecord, fileRemoved: false, recordRemoved: false }
      }
      workingFiles = scanned
      rescanned = true
      const candidates = workingFiles.filter((file) => file.name === item.fileName)
      if (candidates.length > 1) {
        return { ok: false, stage: 'ambiguous', isRecord, fileRemoved: false, recordRemoved: false, files: workingFiles, rescanned }
      }
      if (candidates.length === 1) {
        const mappedKey = recordKeyForFile(candidates[0], workingFiles, records)
        if (mappedKey !== item.key) {
          return { ok: false, stage: 'ambiguous', isRecord, fileRemoved: false, recordRemoved: false, files: workingFiles, rescanned }
        }
        target = {
          handle: candidates[0].handle,
          parent: candidates[0].parent || null,
          fileName: candidates[0].name,
        }
      }
    }
    if (target) {
      const removed = await removeLocalFile(target).catch((error) => ({ ok: false, error: error?.name || 'failed' }))
      if (!removed?.ok) {
        return {
          ok: false, stage: 'file', error: removed?.error || 'failed', isRecord,
          fileRemoved: false, recordRemoved: false, files: workingFiles, rescanned,
        }
      }
    }
  }

  let recordRemoved = false
  if (isRecord) {
    const saved = await removeRecord(item.key).catch(() => false)
    if (saved !== true) {
      return {
        ok: false, stage: 'record', isRecord,
        fileRemoved: !!target, recordRemoved: false,
        files: workingFiles, rescanned, removedHandle: target?.handle || null,
      }
    }
    recordRemoved = true
  }
  return {
    ok: true, isRecord, fileRemoved: !!target, recordRemoved,
    files: workingFiles, rescanned, removedHandle: target?.handle || null,
  }
}
