const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');
const source = fs.readFileSync('src/phone/assets/app-bootstrap.js', 'utf8');
function fn(name) {
  const begin = source.indexOf('  function ' + name + '(');
  assert.ok(begin >= 0, name);
  const next = source.indexOf('\n  function ', begin + 1);
  return source.slice(begin, next < 0 ? source.length : next);
}
function context(extra = {}) { return vm.createContext({URLSearchParams, URL, Promise, Math, String, Number, ...extra}); }

test('a light tap with only a few px of leftward drift does not snap the row open', () => {
  const handlers = {};
  const inner = {style: {transform: ''}};
  const row = {className: 'ip-eprow', children: [inner], parentNode: null};
  const body = {
    __iosMineSwipe: false,
    addEventListener(type, handler) { handlers[type] = handler; },
    querySelectorAll() { return [inner]; },
  };
  const ctx = context({mineSwipe: null, mineSwipeGuardUntil: 0});
  vm.runInContext(fn('bindMineSwipe'), ctx);
  ctx.bindMineSwipe(body);
  handlers.touchstart({touches: [{clientX: 200, clientY: 10}], target: row});
  handlers.touchmove({touches: [{clientX: 192, clientY: 11}]});
  handlers.touchend({});
  assert.equal(inner.style.transform, '', 'a tap (8px drift) must not leave the red delete showing');
});

test('edit toggle reveals delete buttons via the page class and switches the button label', () => {
  const page = {className: 'ios-page'};
  const attrs = {};
  const button = {textContent: '编辑', setAttribute(name, value) { attrs[name] = value; }};
  const announced = [];
  const ctx = context({
    mineEditing: false,
    announce: (text) => announced.push(String(text)),
    document: {getElementById: (id) => (id === 'iosMinePage' ? page : null)},
  });
  vm.runInContext(fn('setMineEditing'), ctx);
  ctx.setMineEditing(true, button);
  assert.equal(ctx.mineEditing, true);
  assert.match(page.className, /mine-editing/, 'editing mode must be marked on the page so CSS reveals the delete buttons');
  assert.equal(button.textContent, '完成');
  assert.equal(attrs['aria-label'], '完成');
  ctx.setMineEditing(false, button);
  assert.equal(ctx.mineEditing, false);
  assert.doesNotMatch(page.className, /mine-editing/);
  assert.equal(button.textContent, '编辑');
  assert.equal(attrs['aria-label'], '编辑');
});

test('rendering the mine page recomputes the used-capacity footer', () => {
  let storageCalls = 0;
  const body = {innerHTML: 'old', appendChild() {}};
  const page = {hidden: false};
  const ctx = context({
    document: {
      getElementById: (id) => (id === 'iosMinePage' ? page : body),
      createElement: () => ({}),
    },
    renderQueueRows: () => 0,
    readLibrary: () => ({shows: []}),
    bindMineSwipe() {},
    storageText() { storageCalls++; },
  });
  vm.runInContext(fn('renderMinePage') + '\n' + fn('renderMinePageIfOpen'), ctx);
  ctx.renderMinePageIfOpen();
  assert.ok(storageCalls >= 1, 'every mine-page render (open / download done / delete) must recompute 已使用');
});

test('legacy HLS package paths are kept as Downloads/hls-<task>/index.m3u8, outside paths stay unmapped', () => {
  const ctx = context({DOWNLOADS_FOLDER: 'Downloads'});
  vm.runInContext(fn('relativeDownloadPath'), ctx);
  const id = '11111111-2222-3333-4444-555555555555';
  assert.equal(
    ctx.relativeDownloadPath('/data/user/0/org.dpdns.zhuiju/files/Downloads/hls-' + id + '/index.m3u8'),
    'Downloads/hls-' + id + '/index.m3u8',
    'old Android HLS package absolute path must survive as the relative package path');
  assert.equal(
    ctx.relativeDownloadPath('Downloads/hls-' + id + '/index.m3u8'),
    'Downloads/hls-' + id + '/index.m3u8',
    'already-relative HLS package path must stay intact');
  assert.equal(ctx.relativeDownloadPath('/tmp/Downloads/hls-' + id + '/index.m3u8'), '',
    'a package-looking path outside the downloads root must not be mapped onto a download');
  assert.equal(ctx.relativeDownloadPath('Downloads/子目录/测试剧 第1集.mp4'), '',
    'ordinary subdirectory files stay unmapped (existing guard)');
  assert.equal(ctx.relativeDownloadPath('Downloads/hls-' + id + '/segment.ts'), '',
    'only the package manifest itself is a playable stored path');
});
