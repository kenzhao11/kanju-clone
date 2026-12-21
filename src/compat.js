// Chrome 113 WebView（安卓手机版）缺少 AbortSignal.any（Chrome 116 才有）。
// 所有页面模块都直接或间接经过 runtime.js，在这里统一补齐，保证旧 WebView 也能发起 /api/play。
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
  try {
    controller.abort(reason)
  } catch {
    controller.abort()
  }
}

export function installAbortSignalPolyfills(SignalCtor = globalThis.AbortSignal, ControllerCtor = globalThis.AbortController) {
  if (!SignalCtor || !ControllerCtor) return false
  let changed = false
  if (typeof SignalCtor.any !== 'function') {
    SignalCtor.any = function any(signals) {
      const controller = new ControllerCtor()
      const list = Array.from(signals || [])
      for (const signal of list) {
        if (signal && signal.aborted) {
          abortController(controller, abortReason(signal))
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
      for (const signal of list) {
        if (!signal || typeof signal.addEventListener !== 'function') continue
        const listener = () => {
          cleanup()
          abortController(controller, abortReason(signal))
        }
        listeners.push([signal, listener])
        signal.addEventListener('abort', listener, { once: true })
      }
      controller.signal.addEventListener?.('abort', cleanup, { once: true })
      return controller.signal
    }
    changed = true
  }
  if (typeof SignalCtor.timeout !== 'function') {
    SignalCtor.timeout = function timeout(milliseconds) {
      const controller = new ControllerCtor()
      const delay = Math.max(0, Number(milliseconds) || 0)
      setTimeout(() => abortController(controller, timeoutReason()), delay)
      return controller.signal
    }
    changed = true
  }
  return changed
}

if (typeof globalThis !== 'undefined') installAbortSignalPolyfills()
