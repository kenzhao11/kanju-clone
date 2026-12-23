// 网页版「我的下载」持久化：保存用户授权的下载目录句柄与下载记录，不修改播放页的下载逻辑。
const DB_NAME = 'kj-premium-downloads';
const STORE = 'kv';
const RECORDS_KEY = 'records';
let dbPromise = null;
// IndexedDB 的读-改-写必须串行；播放页每次 onChange 都会触发异步持久化。
let recordWriteQueue = Promise.resolve();

function openDb() {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    dbPromise = null;
    throw error
  });
  return dbPromise
}

async function withStore(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    let result;
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  })
}

async function getSaved(key) {
  try { return await withStore('readonly', (store) => store.get(key)) } catch { return null }
}

async function setSaved(key, value) {
  try { return await withStore('readwrite', (store) => store.put(value, key)) } catch { return false }
}

async function listDownloadRecords() {
  const rows = await getSaved(RECORDS_KEY);
  return Array.isArray(rows) ? rows : []
}

async function upsertDownloadRecord(record) {
  if (!record?.key) return false
  const write = recordWriteQueue.then(async () => {
    const rows = await listDownloadRecords();
    const index = rows.findIndex((item) => item.key === record.key);
    const next = { ...(index >= 0 ? rows[index] : {}), ...record, time: record.time || Date.now() };
    if (index >= 0) rows[index] = next;
    else rows.unshift(next);
    return setSaved(RECORDS_KEY, rows.slice(0, 100))
  });
  recordWriteQueue = write.catch(() => {});
  return write
}

async function removeDownloadRecord(key) {
  const write = recordWriteQueue.then(async () => {
    const rows = (await listDownloadRecords()).filter((item) => item.key !== key);
    return setSaved(RECORDS_KEY, rows)
  });
  recordWriteQueue = write.catch(() => {});
  return write
}

export { getSaved, listDownloadRecords, removeDownloadRecord, setSaved, upsertDownloadRecord };
