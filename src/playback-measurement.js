const M3U8_RE = /\.m3u8(?:[?#]|$)/i
const PLAY_API_RE = /\/api\/play(?:[?#]|$)/i
const LINES_API_RE = /\/api\/lines(?:[?#]|$)/i

function measurementEnabled(env) {
  try {
    if (env.__PLAYBACK_MEASURE__ === true) return true
    if (new URLSearchParams(env.location?.search || '').get('measure') === '1') return true
    return env.localStorage?.getItem('kj-measure') === '1'
  } catch {
    return false
  }
}

function safePath(value) {
  try { return new URL(String(value), 'https://measurement.invalid').pathname.slice(0, 180) } catch { return '' }
}

export function createPlaybackMeasurement({ env = globalThis, title = '', line = '' } = {}) {
  const enabled = measurementEnabled(env)
  const now = () => Number(env.performance?.now?.() ?? 0)
  const output = env.console?.info?.bind(env.console)
  let currentLine = String(line || '')
  let firstFrameLogged = false
  let playingSeen = false
  let hooksInstalled = false

  const log = (kind, data = {}) => {
    if (!enabled || typeof output !== 'function') return false
    const t = now()
    const event = {
      kind,
      t,
      abs: Number(env.performance?.timeOrigin || 0) + t,
      title: String(title || ''),
      line: currentLine,
      ...data,
    }
    env.__playbackMeasureEvents = env.__playbackMeasureEvents || []
    env.__playbackMeasureEvents.push(event)
    output('[playback-measure]', event)
    return true
  }

  const setLine = (next, { event = true } = {}) => {
    const previous = currentLine
    currentLine = String(next || '')
    if (event && previous && currentLine && currentLine !== previous) log('line-switch', { from: previous, line: currentLine })
    return currentLine
  }

  const firstFrame = ({ event, currentTime = 0 } = {}) => {
    if (event !== 'playing' || !(Number(currentTime) > 0) || firstFrameLogged) return false
    firstFrameLogged = true
    log('first-frame', { currentTime: Number(currentTime) })
    return true
  }

  const start = (data = {}) => {
    firstFrameLogged = false
    playingSeen = false
    log('play-click', data)
  }

  const observePlaying = (currentTime = 0) => {
    playingSeen = true
    return firstFrame({ event: 'playing', currentTime })
  }

  const observeTime = (currentTime = 0) => {
    if (!playingSeen || firstFrameLogged || !(Number(currentTime) > 0)) return false
    firstFrameLogged = true
    log('first-frame', { currentTime: Number(currentTime), via: 'playing+timeupdate' })
    return true
  }

  const watchVideo = (video) => {
    if (!enabled || !video?.addEventListener || video.__playbackMeasureWatched) return false
    video.__playbackMeasureWatched = true
    video.addEventListener('playing', () => observePlaying(video.currentTime || 0))
    video.addEventListener('timeupdate', () => observeTime(video.currentTime || 0))
    return true
  }

  const installNetworkHooks = () => {
    if (!enabled || hooksInstalled) return
    hooksInstalled = true
    const originalFetch = typeof env.fetch === 'function' ? env.fetch.bind(env) : null
    if (originalFetch) {
      env.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : String(input?.url || input || '')
        const media = M3U8_RE.test(url)
        const apiPlay = PLAY_API_RE.test(url)
        const apiLines = LINES_API_RE.test(url)
        const started = now()
        const request = originalFetch(input, init)
        if ((!media && !apiPlay && !apiLines) || !request?.then) return request
        return request.then((response) => {
          const data = { status: response.status, durationMs: now() - started, path: safePath(url) }
          if (apiPlay || apiLines) {
            const kind = apiPlay ? 'api-play-return' : 'api-lines-return'
            try {
              response.clone().json().then((body) => {
                if (apiPlay && body?.line) setLine(body.line)
                const options = Array.isArray(body?.options) ? body.options.map((o, index) => ({
                  provider: String(o.provider || ''), label: String(o.label || ''), status: String(o.status || ''),
                  quality: Number(o.quality) || 0, selected: !!o.selected, originDefault: !!o.originDefault, rank: index + 1,
                })) : []
                log(kind, { ...data, provider: body?.provider || null, line: body?.line || currentLine || null, originDefaultStatus: body?.originDefaultStatus || null, options })
              }).catch(() => log(kind, data))
            } catch { log(kind, data) }
          } else {
            log('m3u8-return', data)
          }
          return response
        }, (error) => {
          log(apiPlay ? 'api-play-return' : 'm3u8-return', { status: 0, durationMs: now() - started, path: safePath(url), error: String(error?.name || error || 'error') })
          throw error
        })
      }
    }

    const XHR = env.XMLHttpRequest
    const proto = XHR?.prototype
    if (!proto || proto.__playbackMeasurePatched) return
    const open = proto.open
    const send = proto.send
    proto.open = function (method, url, ...rest) {
      this.__playbackMeasureUrl = String(url || '')
      return open.call(this, method, url, ...rest)
    }
    proto.send = function (...args) {
      const url = this.__playbackMeasureUrl || ''
      if (M3U8_RE.test(url)) {
        const started = now()
        this.addEventListener('loadend', () => {
          log('m3u8-return', { status: Number(this.status) || 0, durationMs: now() - started, path: safePath(url) })
        }, { once: true })
      }
      return send.apply(this, args)
    }
    proto.__playbackMeasurePatched = true
  }

  if (enabled) {
    env.__playbackMeasureLog = log
    env.__playbackMeasureSetLine = setLine
  }

  return {
    enabled,
    log,
    start,
    setLine,
    firstFrame,
    observePlaying,
    observeTime,
    watchVideo,
    installNetworkHooks,
    now,
  }
}
