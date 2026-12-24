export function createPlaybackStartWatchdog({ timeoutMs = 12000, onTimeout, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer = null
  const stop = () => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  return {
    start() {
      stop()
      timer = setTimer(() => {
        timer = null
        onTimeout?.()
      }, timeoutMs)
    },
    loadedMetadata: stop,
    stop,
  }
}
