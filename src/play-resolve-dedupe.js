const inflight = new Map()

function keyFor(showId, idx, line, options = {}) {
  return JSON.stringify([
    String(showId || ''),
    String(idx ?? ''),
    String(line || ''),
    Number(options.quality) || 0,
    String(options.preferred || ''),
    Boolean(options.strict),
  ])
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
    requestEntry.consumers -= 1
    if (requestEntry.consumers === 0 && !requestEntry.settled) requestEntry.controller.abort()
    return Promise.resolve(null)
  }

  return new Promise((resolve) => {
    let finished = false
    const finish = (value) => {
      if (finished) return
      finished = true
      callerSignal.removeEventListener('abort', onAbort)
      requestEntry.consumers -= 1
      if (requestEntry.consumers === 0 && !requestEntry.settled) requestEntry.controller.abort()
      resolve(value)
    }
    const onAbort = () => finish(null)
    callerSignal.addEventListener('abort', onAbort, { once: true })
    requestEntry.promise.then(finish, () => finish(null))
  })
}
