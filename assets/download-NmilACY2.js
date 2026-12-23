import './styles-Cnou2WYk.js';
import { i as icon, a as initTheme, s as shell, b as bindShell, c as showToast } from './shell-CmhGQzky.js';

const CARDS = [
  { ico: 'phone', kind: '手机', name: 'Android', desc: '适用于 Android 8 及以上手机，支持离线下载。', cta: '下载 Android 版' },
  { ico: 'apple', kind: '手机', name: 'iOS', desc: '适用于 iPhone 与 iPad，支持离线观看。', cta: '下载 iOS 版' },
  { ico: 'monitor', kind: '电视', name: 'TV', desc: '适用于 Android TV 与电视盒子。', cta: '下载 TV 版' },
  { ico: 'monitor', kind: '车机', name: '车机版', desc: '适用于车机大屏与车载设备。', cta: '下载车机版' },
];

const body = `<section class="page-body p-dl-body"><div class="hbo-page hbo-download-page">
  <header class="hbo-page-head">
    <div>
      <p class="hbo-eyebrow">客户端</p>
      <h1>下载客户端</h1>
      <p class="hbo-page-sub">手机、电视与车机，随时继续观看。</p>
    </div>
  </header>
  <div class="dl-grid">
    ${CARDS.map((c) => `<article class="dl-card">
      <span class="dl-ico">${icon(c.ico, 24)}</span>
      <p class="dl-kind">${c.kind}</p>
      <h2 class="dl-name">${c.name}</h2>
      <p class="dl-desc">${c.desc}</p>
      <button class="dl-btn" type="button" data-dl="${c.cta}">${icon('download', 16)}${c.cta}</button>
    </article>`).join('')}
  </div>
</div></section>`;

initTheme();
document.body.classList.add('hbo-subpage', 'hbo-download');
document.getElementById('app').innerHTML = shell({
  body,
  active: '',
  tabActive: '首页',
  hbo: true,
});
bindShell();

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-dl]');
  if (b) showToast('安装包下载即将开放');
});
