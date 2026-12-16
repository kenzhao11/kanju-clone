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

function el(tag, cls) {
  const e = {
    tagName: String(tag).toUpperCase(), className: cls || '', textContent: '', innerHTML: '',
    children: [], parentNode: null, style: {}, attrs: {}, id: '',
    appendChild(c) { c.parentNode = e; e.children.push(c); return c; },
    setAttribute(k, v) { e.attrs[k] = v; if (k === 'id') e.id = v; },
    getAttribute(k) { return k in e.attrs ? e.attrs[k] : null; },
  };
  return e;
}

test('mine page and settings sheet both get the cast battery settings entry without duplicates', () => {
  const created = [];
  const settingsBody = el('div'); settingsBody.id = 'iosSettingsBody';
  const foot = el('div', 'ip-foot');
  const mine = el('div', 'ios-page'); mine.id = 'iosMinePage';
  mine.querySelector = (sel) => (sel === '.ip-foot' ? foot : null);
  const documentStub = {
    getElementById(id) {
      if (id === 'iosSettingsBody') return settingsBody;
      if (id === 'iosMinePage') return mine;
      return created.find((c) => c.id === id) || null;
    },
    createElement(tag) { const e = el(tag); created.push(e); return e; },
  };
  const ctx = vm.createContext({ androidHost: true, document: documentStub });
  vm.runInContext(fn('androidEnsureBatteryEntry'), ctx);
  ctx.androidEnsureBatteryEntry();
  ctx.androidEnsureBatteryEntry();

  assert.equal(settingsBody.children.length, 1, 'settings sheet gets one battery entry');
  assert.equal(settingsBody.children[0].id, 'androidBatterySettingsRow');
  assert.equal(settingsBody.children[0].getAttribute('data-ios-act'), 'open-battery-settings');
  assert.match(settingsBody.children[0].innerHTML, /投屏电池设置/);
  assert.match(settingsBody.children[0].innerHTML, /不受限制/);

  assert.equal(foot.children.length, 1, 'Mine page gets one battery entry');
  assert.equal(foot.children[0].id, 'androidBatteryMineRow');
  assert.equal(foot.children[0].getAttribute('data-ios-act'), 'open-battery-settings');
  assert.equal(foot.children[0].textContent, '投屏电池设置');
});

test('battery entry click is wired to openBatterySettings native action and allowed by bridge', () => {
  assert.match(source, /act === 'open-battery-settings'[\s\S]{0,160}openBatterySettings/);
  const bridge = fs.readFileSync(path.join(__dirname, '../../phone/assets/bridge.js'), 'utf8');
  assert.match(bridge, /openBatterySettings\s*:\s*true/);
  assert.match(bridge, /action === 'openBatterySettings'/);
});
