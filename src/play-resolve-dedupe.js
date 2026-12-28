const inflight = new Map()

function keyFor(showId, idx, line, options = {}) {
  const authToken = options.authContext ?? (() => {
    try { return localStorage.getItem('kj-auth-token') || '' } catch { return '' }
  })()
  return JSON.stringify([
    String(showId || ''),
    String(idx ?? ''),
    String(line || ''),
    Number(options.quality) || 0,
    String(options.preferred || ''),
    Boolean(options.strict),
    String(authToken),
  ])
}

function cancelConsumer(key, entry) {
  entry.consumers -= 1
  if (entry.consumers === 0 && !entry.settled) {
    if (inflight.get(key) === entry) inflight.delete(key)
    entry.controller.abort()
  }
}

export function resolvePlayDeduped(resolvePlay, showId, idx, line = '', options = {}) {
  const key = keyFor(showId, idx, line, options)
  let entry = inflight.get(key)
  if (!entry) {
    const controller = new AbortController()
    entry = { controller, consumers: 0, settled: false, promise: null }
    const { signal: _callerSignal, ...requestOptions } = options
    entry.promise = Promise.resolve()
      .then(() => controller.signal.aborted ? null : resolvePlay(showId, idx, line, { ...requestOptions, signal: controller.signal }))
      .finally(() => {
        entry.settled = true
        if (inflight.get(key) === entry) inflight.delete(key)
      })
    inflight.set(key, entry)
  }

  entry.consumers += 1
  const requestEntry = entry
  const callerSignal = options.signal
  if (!callerSignal) {
    return requestEntry.promise.finally(() => { requestEntry.consumers -= 1 })
  }
  if (callerSignal.aborted) {
    cancelConsumer(key, requestEntry)
    return Promise.resolve(null)
  }

  return new Promise((resolve) => {
    let finished = false
    const finish = (value) => {
      if (finished) return
      finished = true
      callerSignal.removeEventListener('abort', onAbort)
      cancelConsumer(key, requestEntry)
      resolve(value)
    }
    const onAbort = () => finish(null)
    callerSignal.addEventListener('abort', onAbort, { once: true })
    requestEntry.promise.then(finish, () => finish(null))
  })
}
