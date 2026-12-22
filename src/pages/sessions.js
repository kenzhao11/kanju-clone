import '../styles.css'
import { icon } from '../icons.js'
import { shell, bindShell, initTheme, pageHead, showToast } from '../shell.js'

const body = `<section class="page-body"><div class="hbo-page hbo-sessions-page">
  <div class="hbo-page-head">
    <div>
      <p class="hbo-eyebrow">我的片库</p>
      <h1>会话记录</h1>
      <p class="hbo-page-sub">本机最近聊过的内容</p>
    </div>
    <div class="hbo-head-chips"><span class="count-chip">0</span><span class="src-chip">本机</span></div>
  </div>
  <label class="searchbar hbo-searchbar">
    ${icon('search', 15)}
    <input type="search" id="filter" placeholder="搜索会话" />
  </label>
  <section class="lib-panel hbo-panel" aria-label="会话列表">
    <div class="empty-card">暂无本机会话</div>
  </section>
</div></section>`

initTheme()
document.body.classList.add('hbo-subpage', 'hbo-sessions')
document.getElementById('app').innerHTML = shell({
  body,
  active: '历史',
  tabActive: '历史',
  hbo: true,
})
bindShell()

document.getElementById('filter')?.addEventListener('input', (e) => {
  if (e.target.value.trim()) showToast('本机还没有记录，去首页问点什么吧')
})
