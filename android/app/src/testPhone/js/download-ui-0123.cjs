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

test('mergeSnapshotTasks keeps a fresh pending optimistic row until native snapshot contains the episode', () => {
  const pending = {id: 'dl-show-2-pending', showId: 'show', epKey: '2', status: 'queued', pending: true, pendingAt: Date.now()};
  const ctx = context({queueTasks: [pending], isDeletedEpisode: () => false});
  vm.runInContext(fn('mergeSnapshotTasks'), ctx);
  const merged = ctx.mergeSnapshotTasks([{id: 'n1', showId: 'show', epKey: '0', status: 'running'}]);
  assert.equal(merged.length, 2);
  assert.ok(merged.some((task) => task.epKey === '2' && task.pending === true), 'third tapped episode must not vanish when an earlier snapshot arrives');
  const settled = ctx.mergeSnapshotTasks([{id: 'n2', showId: 'show', epKey: '2', status: 'queued'}]);
  assert.equal(settled.filter((task) => String(task.epKey) === '2').length, 1, 'once native owns the episode the optimistic copy must not duplicate it');
});

test('mergeSnapshotTasks drops stale pending rows and tombstoned episodes', () => {
  const stale = {id: 'old', showId: 'show', epKey: '5', status: 'queued', pending: true, pendingAt: Date.now() - 6 * 60 * 1000};
  const gone = {id: 'gone', showId: 'show', epKey: '6', status: 'queued', pending: true, pendingAt: Date.now()};
  const ctx = context({queueTasks: [stale, gone], isDeletedEpisode: (showId, key) => String(key) === '6'});
  vm.runInContext(fn('mergeSnapshotTasks'), ctx);
  assert.equal(ctx.mergeSnapshotTasks([]).length, 0);
});

test('android startBatch shows optimistic queued rows immediately for every tapped episode', async () => {
  const posts = [];
  const ctx = context({
    androidHost: true, androidSupportsNativeAction: () => true, nativeDownloadUnavailable() {},
    showMeta: () => ({id: 'guyu', title: '谷雨', cover: '', total: 3}), currentLine: () => '',
    epNodes: () => [], rememberBatchShow() {}, isDeletedEpisode: () => false, clearDeletedEpisode() {},
    epKeyOf: (n) => String(n.dataset.ep), epLabelOf: (n) => n.textContent, safeName: (x) => x,
    saveQueue() {}, renderDownloadLibrary() {}, syncDownloadPage() {}, announce() {},
    postNative: (p) => posts.push(p), queueTasks: [], extensionOf: () => '.mp4',
  });
  vm.runInContext(fn('startBatch'), ctx);
  const count = await ctx.startBatch([
    {dataset: {ep: '0'}, textContent: '第1集'},
    {dataset: {ep: '1'}, textContent: '第2集'},
    {dataset: {ep: '2'}, textContent: '第3集'},
  ]);
  assert.equal(count, 3);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].items.length, 3);
  assert.deepEqual(ctx.queueTasks.map((task) => String(task.epKey)), ['0', '1', '2']);
  assert.ok(ctx.queueTasks.every((task) => task.pending === true && task.status === 'queued'));
});

test('storageText reports downloaded library bytes instead of the web-only estimate', async () => {
  const ctx = context({
    readLibrary: () => ({shows: [{eps: [{size: 300 * 1048576}, {size: 200 * 1048576}]}]}),
    navigator: {storage: {estimate: () => Promise.resolve({usage: 0, quota: 100000000000})}},
    document: {getElementById: () => null},
  });
  vm.runInContext(fn('megabyte') + '\n' + fn('storageText'), ctx);
  const box = ctx.storageText();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(box.used, '已使用 500.0 MB');
});

test('downloaded episode body has an opaque background so the red delete button never shows through', () => {
  assert.match(source, /\.ip-epbody\{[^}]*background:/);
});

test('mine swipe resets every other row when a new row is touched', () => {
  const handlers = {};
  const inner1 = {style: {transform: ''}}, inner2 = {style: {transform: ''}};
  const row1 = {className: 'ip-eprow', children: [inner1], parentNode: null};
  const row2 = {className: 'ip-eprow', children: [inner2], parentNode: null};
  const body = {
    __iosMineSwipe: false,
    addEventListener(type, handler) { handlers[type] = handler; },
    querySelectorAll() { return [inner1, inner2]; },
  };
  const ctx = context({mineSwipe: null});
  vm.runInContext(fn('bindMineSwipe'), ctx);
  ctx.bindMineSwipe(body);
  handlers.touchstart({touches: [{clientX: 200, clientY: 10}], target: row1});
  handlers.touchmove({touches: [{clientX: 140, clientY: 12}]});
  assert.match(String(inner1.style.transform), /translateX\(-60px\)/);
  handlers.touchend({});
  assert.equal(inner1.style.transform, 'translateX(-84px)');
  handlers.touchstart({touches: [{clientX: 200, clientY: 10}], target: row2});
  assert.equal(inner1.style.transform, '', 'previously swiped row must reset when another row is touched');
});
