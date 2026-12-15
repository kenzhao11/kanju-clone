// 网页下载兜底：非 Chrome/Edge（无 File System Access API）时由 SW 把
// 页面流式喂过来的分片直接吐成附件下载，页面内存里不留整集文件。
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

const pendingStreams = new Map()

self.addEventListener('message', (event) => {
  if (event.data?.type === 'episode-download-stream' && event.data.id) {
    pendingStreams.set(event.data.id, event.data.stream)
  }
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (!url.pathname.endsWith('/__episode_download__')) return
  const id = url.searchParams.get('id') || ''
  const stream = pendingStreams.get(id)
  pendingStreams.delete(id)
  if (!stream) return
  const name = url.searchParams.get('name') || 'episode.mp4'
  event.respondWith(new Response(stream, {
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    },
  }))
})
