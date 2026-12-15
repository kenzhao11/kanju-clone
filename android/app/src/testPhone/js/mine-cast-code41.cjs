const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../../phone/assets/app-bootstrap.js'), 'utf8');
function fn(name) {
  const begin = source.indexOf('  function ' + name + '(');
  assert.ok(begin >= 0, name + ' must exist in android bootstrap');
  let next = source.indexOf('\n  function ', begin + 1);
  if (next < 0) next = source.indexOf('\n  if (androidHost) {', begin + 1);
  return source.slice(begin, next < 0 ? source.length : next);
}
function context(extra = {}) {
  return vm.createContext({ URLSearchParams, URL, Promise, Math, String, Number, JSON, ...extra });
}

function el(tag, cls, text) {
  const e = {
    tagName: String(tag).toUpperCase(), className: cls || '', textContent: text || '',
    children: [], parentNode: null, style: {}, dataset: {}, attrs: {}, listeners: {}, id: '',
    appendChild(c) { c.parentNode = e; e.children.push(c); return c; },
    setAttribute(k, v) { e.attrs[k] = v; if (k === 'id') e.id = v; },
    getAttribute(k) { return k in e.attrs ? e.attrs[k] : null; },
    removeAttribute(k) { delete e.attrs[k]; },
    addEventListener(t, h) { (e.listeners[t] = e.listeners[t] || []).push(h); },
    querySelector(sel) {
      const want = sel.replace(/^\./, '');
      const walk = (n) => {
        for (const c of n.children || []) {
          if (String(c.className || '').split(' ').includes(want)) return c;
          const r = walk(c);
          if (r) return r;
        }
        return null;
      };
      return walk(e);
    },
    querySelectorAll() { return []; },
    remove() { if (e.parentNode) { const i = e.parentNode.children.indexOf(e); if (i >= 0) e.parentNode.children.splice(i, 1); e.parentNode = null; } },
  };
  return e;
}

test('bottom playlists tab becomes Mine and opens the downloads page; playlists stay in sidebar', () => {
  const ico = el('span', 'tb-ico', '');
  const label = el('span', 'tb-label', '片单');
  const tab = el('a', 'tab', '');
  tab.appendChild(ico); tab.appendChild(label);
  tab.setAttribute('href', '/playlists/');
  const homeLabel = el('span', 'tb-label', '首页');
  const homeTab = el('a', 'tab on', ''); homeTab.appendChild(homeLabel);
  const sbLinks = el('div', 'sb-links', '');
  const byId = {};
  const documentStub = {
    querySelectorAll(sel) {
      if (sel.includes('.tabbar')) return [homeTab, tab];
      if (sel.includes('data-pw-act')) return [];
      return [];
    },
    querySelector(sel) { return sel.includes('sb-links') ? sbLinks : null; },
    getElementById(id) { return byId[id] || null; },
    createElement(tag) { return el(tag, '', ''); },
  };
  let opened = 0;
  const ctx = context({
    androidHost: true, queueTasks: [],
    document: documentStub,
    localStorage: { setItem() {}, getItem() { return null; } },
    openMinePage() { opened++; },
    androidStartCast() {},
    postNative() {},
    announce() {},
  });
  vm.runInContext(fn('androidRemoveNode') + '\n' + fn('androidRemoveDanmaku') + '\n' + String.fromCharCode(10) + fn('androidSyncLibraryFromNativeQueue') + String.fromCharCode(10) + fn('androidApplyMineTabAndCast'), ctx);
  ctx.androidApplyMineTabAndCast();
  assert.equal(label.textContent, '我的', 'fifth tab must be renamed to 我的');
  assert.equal(homeLabel.textContent, '首页', 'other tabs untouched');
  assert.equal(tab.attrs['data-android-mine-tab'], '1');
  const clicks = tab.listeners.click || [];
  assert.equal(clicks.length, 1, 'mine tab must install a click handler');
  let prevented = false;
  clicks[0]({ preventDefault() { prevented = true; }, stopImmediatePropagation() {} });
  assert.ok(prevented, 'mine tab click must not navigate to /playlists/');
  assert.equal(opened, 1, 'mine tab click must open the native-backed downloads (Mine) page');
  const link = sbLinks.children.find((c) => String(c.className).includes('android-playlists-link'));
  assert.ok(link, 'playlists entry must be preserved in the sidebar');
  assert.equal(link.attrs.href, '/playlists/');
  assert.match(String(link.textContent) + JSON.stringify(link.children.map((c) => c.textContent)), /片单/);
});

test('danmaku buttons are removed, danmaku is switched off, and a Cast button takes their place', () => {
  const btnDm = el('button', 'dm-icon', '弹'); btnDm.id = 'btnDm';
  const btnSet = el('button', 'dm-icon', '弹'); btnSet.id = 'btnDmSet';
  const bar = el('div', 'pl-btns-m', '');
  bar.appendChild(btnDm); bar.appendChild(btnSet);
  const plDm = el('div', 'pl-pop pl-dmset', ''); plDm.id = 'plDm';
  const pwCastAct = el('button', 'pw-act', '投屏'); pwCastAct.setAttribute('data-pw-act', 'cast');
  const pwCastTab = el('button', 'pw-tab', '投屏'); pwCastTab.setAttribute('data-pw-tab', 'cast');
  const pwCastPane = el('div', 'pw-pane', ''); pwCastPane.id = 'pwCast';
  const byId = { btnDm, btnDmSet: btnSet, plDm, pwCast: pwCastPane };
  const stored = {};
  const documentStub = {
    querySelectorAll(sel) {
      if (sel.includes('data-pw-act') && sel.includes('data-pw-tab')) return [pwCastAct, pwCastTab];
      if (sel.includes('data-pw-act')) return [pwCastAct];
      if (sel.includes('data-pw-tab')) return [pwCastTab];
      if (sel.includes('dm-input') || sel.includes('dm-layer') || sel.includes('danmaku')) return [];
      return [];
    },
    querySelector() { return null; },
    getElementById(id) { return byId[id] || null; },
    createElement(tag) { return el(tag, '', ''); },
  };
  let castStarted = 0;
  const ctx = context({
    androidHost: true, queueTasks: [],
    document: documentStub,
    localStorage: { setItem(k, v) { stored[k] = v; }, getItem() { return null; } },
    openMinePage() {},
    androidStartCast() { castStarted++; },
    postNative() {},
    announce() {},
  });
  vm.runInContext(fn('androidRemoveNode') + '\n' + fn('androidRemoveDanmaku') + '\n' + String.fromCharCode(10) + fn('androidSyncLibraryFromNativeQueue') + String.fromCharCode(10) + fn('androidApplyMineTabAndCast'), ctx);
  ctx.androidApplyMineTabAndCast();
  assert.ok(!bar.children.includes(btnSet), 'btnDmSet must be removed from the player bar');
  assert.ok(!bar.children.includes(btnDm), 'btnDm must be removed too');
  assert.equal(stored['kj-dm'], '0', 'danmaku display must be switched off');
  const castBtn = bar.children.find((c) => c.id === 'androidCastBtn');
  assert.ok(castBtn, 'a Cast button must take the danmaku slot');
  assert.equal(castBtn.textContent, '投屏');
  castBtn.listeners.click[0]({ preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(castStarted, 1, 'cast button must start native casting');
  assert.equal(pwCastAct.style.display, 'none', 'old fake cast action must be hidden');
  assert.equal(pwCastTab.style.display, 'none', 'old fake cast tab must be hidden');
  assert.ok(pwCastPane.style.display === 'none' || pwCastPane.hidden, 'old cast pane must be hidden');
  // second run must not duplicate the cast button or the sidebar link
  ctx.androidApplyMineTabAndCast();
  assert.equal(bar.children.filter((c) => c.id === 'androidCastBtn').length, 1);
});

test('mine page library is rebuilt from the native queue (done tasks incl. legacy HLS packages), not web records alone', () => {
  const recorded = [];
  const ctx = context({
    androidHost: true, queueTasks: [],
    queueTasks: [
      { id: 't1', status: 'done', path: 'Downloads/剧 第1集.mp4', showId: 's1', title: '剧', epKey: '1', epLabel: '第1集', size: 100 },
      { id: 't2', status: 'done', path: 'Downloads/hls-t2/index.m3u8', showId: 's1', title: '剧', epKey: '2', epLabel: '第2集' },
      { id: 't3', status: 'running', path: '', showId: 's1', title: '剧', epKey: '3' },
      { id: 't4', status: 'done', path: '', showId: 's1', title: '剧', epKey: '4' },
    ],
    recordDownloaded(payload, meta) { recorded.push({ payload, meta }); },
  });
  vm.runInContext(fn('androidSyncLibraryFromNativeQueue'), ctx);
  ctx.androidSyncLibraryFromNativeQueue();
  assert.equal(recorded.length, 2, 'only done tasks with a real path are rebuilt from the native queue');
  assert.equal(recorded[0].payload.path, 'Downloads/剧 第1集.mp4');
  assert.equal(recorded[1].payload.path, 'Downloads/hls-t2/index.m3u8', 'legacy HLS package episodes must appear in Mine too');
  assert.equal(recorded[1].meta.epKey, '2');
});
