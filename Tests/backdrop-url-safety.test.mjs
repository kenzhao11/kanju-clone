import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { safeBackdropUrl, backdropCss, setBackdrop } from '../src/backdrop.js'

const player = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')

test('unsafe backdrop URL protocols are rejected', () => {
  assert.equal(safeBackdropUrl('javascript:alert(1)'), '')
  assert.equal(safeBackdropUrl('data:text/html,<script>alert(1)</script>'), '')
  assert.equal(safeBackdropUrl('vbscript:msgbox(1)'), '')
  assert.equal(safeBackdropUrl('  '), '')
  assert.equal(backdropCss('javascript:alert(1)'), '')
})

test('http(s) and image data URLs are allowed', () => {
  assert.equal(safeBackdropUrl('https://example.com/a.jpg'), 'https://example.com/a.jpg')
  assert.equal(safeBackdropUrl('/api/image?id=1'), 'https://localhost/api/image?id=1')
  assert.equal(safeBackdropUrl('data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E'), 'data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E')
})

test('quotes and CSS syntax in URLs cannot break out of url()', () => {
  const css = backdropCss('https://example.com/a\");background:red;/*.jpg')
  assert.ok(css.startsWith('url("'))
  assert.ok(css.endsWith('")'))
  // The raw quote sequence must be percent-encoded or escaped; no premature url() close.
  const inner = css.slice(5, -2)
  assert.doesNotMatch(inner, /(?<!\\)"/)
  assert.equal(css.split('")').length, 2, 'only the final quote closes url()')
})

test('setBackdrop writes only backgroundImage through CSSOM', () => {
  const calls = []
  const el = {
    style: {
      backgroundImage: '',
      removeProperty(name) {
        calls.push(['remove', name])
        return ''
      },
    },
  }
  assert.equal(setBackdrop(el, 'javascript:alert(1)'), false)
  assert.equal(el.style.backgroundImage, '')
  assert.deepEqual(calls, [['remove', 'background-image']])
  assert.equal(setBackdrop(el, 'https://example.com/a.jpg'), true)
  assert.equal(el.style.backgroundImage, 'url("https://example.com/a.jpg")')
})

test('player template never interpolates poster URLs into inline style attributes', () => {
  assert.doesNotMatch(player, /style="[^"]*background-image\s*:\s*url\(/i)
  assert.doesNotMatch(player, /style="[^"]*url\('\$\{/, 'no escaped JS URL inside CSS url()')
  assert.match(player, /setBackdrop\(document\.querySelector\('\.pw-detail-bg'\), detailBackdrop\)/)
  assert.match(player, /setBackdrop\(document\.querySelector\('\.pw-card-bg'\), detailPoster\)/)
})
