// Android System WebView 113 缺少 AbortSignal.any（Chrome 116 才有）；旧版也缺 timeout。
function abortReason(signal) {
  if (signal && signal.reason !== undefined) return signal.reason
  if (typeof DOMException !== 'undefined') return new DOMException('This operation was aborted', 'AbortError')
  const error = new Error('This operation was aborted')
  error.name = 'AbortError'
  return error
}
function timeoutReason() {
  if (typeof DOMException !== 'undefined') return new DOMException('signal timed out', 'TimeoutError')
  const error = new Error('signal timed out')
  error.name = 'TimeoutError'
  return error
}
function abortController(controller, reason) {
  try { controller.abort(reason) } catch { controller.abort() }
}

export function installAbortSignalAny(SignalCtor = globalThis.AbortSignal, ControllerCtor = globalThis.AbortController) {
  if (!SignalCtor || !ControllerCtor || typeof SignalCtor.any === 'function') return false
  SignalCtor.any = function any(input) {
    const signals = Array.from(input || [])
    const controller = new ControllerCtor()
    for (const signal of signals) {
      if (signal?.aborted) { abortController(controller, abortReason(signal)); return controller.signal }
    }
    const listeners = []
    const cleanup = () => {
      for (const [signal, listener] of listeners) {
        try { signal.removeEventListener('abort', listener) } catch {}
      }
      listeners.length = 0
    }
    for (const signal of signals) {
      if (!signal || typeof signal.addEventListener !== 'function') continue
      const listener = () => { cleanup(); abortController(controller, abortReason(signal)) }
      listeners.push([signal, listener])
      signal.addEventListener('abort', listener, { once: true })
    }
    try { controller.signal.addEventListener('abort', cleanup, { once: true }) } catch {}
    return controller.signal
  }
  return true
}

export function installAbortSignalPolyfills(SignalCtor = globalThis.AbortSignal, ControllerCtor = globalThis.AbortController) {
  let changed = installAbortSignalAny(SignalCtor, ControllerCtor)
  if (SignalCtor && ControllerCtor && typeof SignalCtor.timeout !== 'function') {
    SignalCtor.timeout = function timeout(milliseconds) {
      const controller = new ControllerCtor()
      setTimeout(() => abortController(controller, timeoutReason()), Math.max(0, Number(milliseconds) || 0))
      return controller.signal
    }
    changed = true
  }
  return changed
}

if (typeof globalThis !== 'undefined') installAbortSignalPolyfills()
