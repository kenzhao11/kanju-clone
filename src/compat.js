// Android System WebView 113 does not implement AbortSignal.any. Install the small
// standards-compatible fallback before runtime.js starts health or playback requests.
export function installAbortSignalAny(SignalCtor = globalThis.AbortSignal, ControllerCtor = globalThis.AbortController) {
  if (!SignalCtor || !ControllerCtor || typeof SignalCtor.any === 'function') return false
  SignalCtor.any = function any(input) {
    const signals = Array.from(input || [])
    const controller = new ControllerCtor()
    for (const signal of signals) {
      if (signal?.aborted) {
        try { controller.abort(signal.reason) } catch { controller.abort() }
        return controller.signal
      }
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
      const listener = () => {
        cleanup()
        try { controller.abort(signal.reason) } catch { controller.abort() }
      }
      listeners.push([signal, listener])
      signal.addEventListener('abort', listener, { once: true })
    }
    try { controller.signal.addEventListener('abort', cleanup, { once: true }) } catch {}
    return controller.signal
  }
  return true
}

if (typeof globalThis !== 'undefined') installAbortSignalAny()
