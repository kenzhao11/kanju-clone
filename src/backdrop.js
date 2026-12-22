// Safe CSS background helper: only allow http(s) and raster/svg data image URLs,
// and apply them through CSSOM instead of interpolating into HTML style attributes.
export function safeBackdropUrl(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  if (/^data:image\//i.test(raw)) return raw
  try {
    const base = typeof location !== 'undefined' && location?.href ? location.href : 'https://localhost/'
    const parsed = new URL(raw, base)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href
  } catch {
    /* invalid URL */
  }
  return ''
}

export function backdropCss(value) {
  const safe = safeBackdropUrl(value)
  if (!safe) return ''
  const quoted = safe.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n\f]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `)
  return `url("${quoted}")`
}

export function setBackdrop(el, value) {
  if (!el) return false
  const css = backdropCss(value)
  if (!css) {
    el.style.removeProperty('background-image')
    return false
  }
  el.style.backgroundImage = css
  return true
}
