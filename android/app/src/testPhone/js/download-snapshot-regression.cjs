const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../../phone/assets/app-bootstrap.js'), 'utf8');

// 按花括号配对截取函数（跳过字符串与注释），避免被内部 if/for 的换行误导
function sliceBalanced(src, startIdx, openChar, closeChar) {
  const open = src.indexOf(openChar, startIdx);
  assert.ok(open >= 0, 'opening token not found');
  let depth = 0, quote = '', i = open;
  for (; i < src.length; i++) {
    const ch = src[i], prev = src[i - 1];
    if (quote) {
      if (ch === quote && prev !== '\\') quote = '';
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(startIdx, i + 1); }
  }
  throw new Error('unclosed block from ' + startIdx);
}

function extractFn(name) {
  const begin = source.indexOf('  function ' + name + '(');
  assert.ok(begin >= 0, 'generated Android bootstrap must define function ' + name);
  return sliceBalanced(source, begin, '{', '}');
}

function extractSnapshotHandler() {
  const anchor = '  window.__zhuijuDownloads = function (kind, tasks) {';
  const begin = source.indexOf(anchor);
  assert.ok(begin >= 0, 'snapshot handler exists');
  return sliceBalanced(source, begin, '{', '}') + ';';
}

function makeContext({initialQueue = []} = {}) {
  const library = {shows: []};
  const ctx = {
    Date, String, Number, Math, isFinite, JSON,
    androidHost: true,
    window: {},
    handleDeleteResult: () => {},
    saveQueue: () => {}, renderDownloadLibrary: () => {}, syncDownloadPage: () => {}, renderMinePageIfOpen: () => {},
    isDeletedEpisode: () => false,
    relativeDownloadPath: (p) => String(p || ''),
    readLibrary: () => ({shows: JSON.parse(JSON.stringify(library.shows))}),
    writeLibrary: (lib) => { library.shows = JSON.parse(JSON.stringify(lib.shows)); },
    __library: library,
  };
  vm.createContext(ctx);
  vm.runInContext('var queueTasks = ' + JSON.stringify(initialQueue) + '; var downloadState = {busy:false}; var QUEUE_RANK = {running:0,resolving:1,queued:2,paused:3,failed:4};', ctx);
  for (const dep of ['latestAt']) {
    if (source.includes('function ' + dep + '(')) vm.runInContext(extractFn(dep), ctx);
  }
  vm.runInContext(extractFn('recordDownloaded'), ctx);
  vm.runInContext(extractFn('queueTaskRows'), ctx);
  // mergeSnapshotTasks 必须存在于生成物中：若缺失这里立刻失败，而不是静默跳过
  vm.runInContext(extractFn('mergeSnapshotTasks'), ctx);
  vm.runInContext(extractSnapshotHandler(), ctx);
  return ctx;
}

function build24Done() {
  const tasks = [];
  const add = (showId, title, keys) => {
    for (const key of keys) tasks.push({
      id: 'task-' + showId + '-' + key, status: 'done', path: '/data/user/0/org.dpdns.zhuiju/files/Downloads/' + showId + '-' + key + '.mp4',
      showId, title, epKey: String(key), epLabel: '第' + key + '集', size: 720358736, received: 720358736, total: 720358736,
    });
  };
  add('bairi', '百日谎言', Array.from({length: 13}, (_, i) => i + 4));
  add('signal', '第二个信号', [1, 2]);
  add('jinfeng', '疾风劲草', [1, 2]);
  add('xinsu', '心诉', [2]);
  add('blues', '我们的蓝调时光', [1, 4, 5, 6, 7]);
  add('xiren', '喜人奇妙夜', [1]);
  assert.equal(tasks.length, 24);
  return tasks;
}

test('原生快照入口不抛异常并把 24 条 done 全部写进网页我的下载片库', () => {
  const tasks = build24Done();
  const ctx = makeContext();
  ctx.window.__zhuijuDownloads('snapshot', tasks);
  const epsTotal = ctx.__library.shows.reduce((sum, s) => sum + s.eps.length, 0);
  assert.equal(epsTotal, 24, '24 条 done 应全部入库');
  const blues = ctx.__library.shows.find((s) => s.title === '我们的蓝调时光');
  assert.ok(blues, '蓝调时光必须存在');
  assert.equal(blues.eps.length, 5, '蓝调时光第 1/4/5/6/7 集共 5 集都应显示');
});

test('原生已有同集 done 时替换旧 optimistic 排队任务，队列卡片行消失', () => {
  const tasks = build24Done();
  const target = tasks.find((t) => t.showId === 'xiren' && t.epKey === '1');
  const stalePending = {id: 'dl-xiren-1-pending-0', showId: 'xiren', epKey: '1', status: 'queued', pending: true, pendingAt: Date.now(), title: '喜人奇妙夜', epLabel: target.epLabel};
  const ctx = makeContext({initialQueue: [stalePending]});
  ctx.window.__zhuijuDownloads('snapshot', tasks);
  const activeRows = ctx.queueTaskRows();
  assert.equal(activeRows.length, 0, '已完成后上方正在下载/排队卡片不应再有行（排队中/继续必须消失）');
});

test('mergeSnapshotTasks 保留未进原生快照的新鲜 pending，剔除超 5 分钟或同集已 done 的 pending', () => {
  const ctx = makeContext();
  const now = Date.now();
  vm.runInContext('queueTasks = ' + JSON.stringify([
    {id: 'p-fresh', showId: 'fresh', epKey: '3', status: 'queued', pending: true, pendingAt: now},
    {id: 'p-stale', showId: 'stale', epKey: '2', status: 'queued', pending: true, pendingAt: now - 6 * 60 * 1000},
    {id: 'p-done', showId: 'done', epKey: '1', status: 'queued', pending: true, pendingAt: now},
  ]) + ';', ctx);
  const merged = ctx.mergeSnapshotTasks([{id: 'native-done', showId: 'done', epKey: '1', status: 'done', path: '/x/done-1.mp4'}]);
  const ids = Array.from(merged, (m) => m.id);
  assert.ok(ids.includes('native-done'));
  assert.ok(ids.includes('p-fresh'), '未进原生快照的新鲜 pending 保留避免闪烁');
  assert.ok(!ids.includes('p-stale'), '超 5 分钟的陈旧 pending 不再挂着');
  assert.ok(!ids.includes('p-done'), '同集已 done 的 optimistic 行被原生快照取代');
});

test('下载选集 6 宫格 CSS 约束长集名单元格不撑破不溢出相邻格', () => {
  assert.ok(/\.ios-page \.ip-cell\{[^}]*min-width:0[^}]*overflow:hidden/.test(source) || /\.ios-page \.ip-cell\{[^}]*overflow:hidden[^}]*min-width:0/.test(source), '格子必须 min-width:0 且 overflow:hidden');
  assert.match(source, /\.ios-page \.ip-cell > span:first-child\{[^}]*overflow:hidden[^}]*text-overflow:ellipsis/, '长集名 span 需省略显示');
});

test('长集名切换三列并最多两行，短集名保持六列', () => {
  assert.match(source, /ip-grid-long/, '长集名需要三列布局标记');
  assert.match(source, /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/, '长集名三列');
  assert.match(source, /-webkit-line-clamp:2/, '长集名最多两行');
  assert.match(source, /grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/, '短集名六列');
});
