import asyncio, json, os, time
from urllib.parse import urlparse, parse_qs
from playwright.async_api import async_playwright

BASE='http://127.0.0.1:5199'
SHOW_ID='av_11r8C6YQBbEwnXSLgPkpXBr8a6knud-m8Zj5bcSXdcpG8mQ-vMYEC-OmE6GG0wYU8_vDj7_XQCQ98mo'
SHOW_TITLE='后会友期'
VIDEO=open(r'C:\Users\kenzh\AppData\Local\Temp\smoke.mp4','rb').read()
CORS={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PUT,DELETE,OPTIONS','content-type':'application/json'}

async def main():
  progress=[]
  log=[]
  def note(s): log.append(s); print(s)
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path=r'C:\Program Files\Google\Chrome\Application\chrome.exe', headless=True, args=['--mute-audio','--no-first-run','--disable-extensions','--autoplay-policy=no-user-gesture-required'])
    c=await b.new_context(viewport={'width':1440,'height':900},locale='zh-CN')
    await c.add_init_script("try{localStorage.setItem('kj-notice-seen','1')}catch(e){}")
    async def route(r):
      nonlocal progress
      req=r.request; url=req.url; u=urlparse(url); path=u.path
      if path=='/__smoke.mp4':
        await r.fulfill(status=200, headers={'content-type':'video/mp4','accept-ranges':'bytes'}, body=VIDEO)
        return
      if '/api/' not in path:
        await r.continue_(); return
      if req.method=='OPTIONS':
        await r.fulfill(status=204, headers=CORS, body=''); return
      async def j(status,obj):
        await r.fulfill(status=status, headers=CORS, body=json.dumps(obj,ensure_ascii=False))
      if path=='/api/health': return await j(200,{'ok':True})
      if path=='/api/home-feed': return await j(404,{'error':'mock use catalog'})
      if path=='/api/auth/login': return await j(200,{'token':'smoke-token','user':{'username':'tvtest','id':'smoke'}})
      if path=='/api/auth/me': return await j(200,{'user':{'username':'tvtest','id':'smoke'}})
      if path=='/api/auth/logout': return await j(200,{'ok':True})
      if path=='/api/user/progress/bulk': return await j(200,{'ok':True})
      if path=='/api/user/progress':
        if req.method=='PUT':
          try:
            body=json.loads(req.post_data or '{}')
            if body.get('showId'):
              body={**body,'title':SHOW_TITLE,'year':2026,'area':'中国大陆','genres':['古装','奇幻'],'poster':'','remarks':'更新至16集','kind':'series'}
              progress=[x for x in progress if x.get('showId')!=body['showId']]
              progress.append(body)
          except Exception as e: note('put progress err '+str(e))
          return await j(200,{'ok':True})
        if req.method=='GET': return await j(200,{'items':progress})
        return await j(200,{'ok':True})
      if path=='/api/play':
        q=parse_qs(u.query); ep=int((q.get('ep') or ['0'])[0]); sid=(q.get('show') or [''])[0]
        return await j(200,{'url':BASE+'/__smoke.mp4','kind':'mp4','showId':sid,'idx':ep,'episodeNumber':ep+1,'provider':'test','line':'默认','attemptId':'smoke','quality':1080,'options':[{'provider':'test','line':'默认','label':'默认','quality':1080,'verified':True}]})
      if path=='/api/lines':
        return await j(200,{'options':[{'provider':'test','line':'默认','label':'默认','quality':1080,'verified':True}]})
      if path=='/api/playback-result': return await j(200,{'ok':True})
      if path=='/api/danmaku': return await j(200,{'items':[]})
      if path=='/api/list':
        q=parse_qs(u.query); kw=(q.get('q') or [''])[0]
        items=[{'id':SHOW_ID,'title':SHOW_TITLE,'year':2026,'area':'中国大陆','genres':['古装','奇幻'],'poster':'','remarks':'更新至16集','heatValue':10000,'kind':'series','availability':{'state':'playable'}}] if kw else []
        return await j(200,{'items':items,'total':len(items),'page':1,'pageSize':24})
      if path=='/api/show':
        return await j(404,{'error':'use local catalog'})
      if path=='/api/show-calendar' or path=='/api/home-calendar': return await j(200,{'days':[]})
      return await j(200,{'ok':True})

    await c.route('**/*', route)
    pg=await c.new_page()
    errors=[]
    pg.on('pageerror', lambda e: errors.append(str(e)))
    out={'steps':[]}
    def step(name,ok,detail=''):
      out['steps'].append({'name':name,'ok':bool(ok),'detail':detail}); print(name,ok,detail)
      if not ok: raise AssertionError(name+' '+detail)

    await pg.goto(BASE+'/',wait_until='domcontentloaded',timeout=30000)
    await pg.wait_for_selector('.pcard-link',timeout=20000)
    # 1 login
    await pg.evaluate("document.querySelector('.btn-login')?.click()")
    await pg.wait_for_selector('#modalWrap.on',timeout=5000)
    await pg.fill('#authUsername','tvtest')
    await pg.fill('#authPassword','smoke-test-pass-123')
    await pg.click('#authSubmit')
    await pg.wait_for_function("document.querySelector('.sb-name')?.textContent.trim() === 'tvtest'",timeout=8000)
    step('登录(tvtest 模拟接口)',True,'用户名 tvtest 已显示')
    # 2 search
    await pg.fill('#q',SHOW_TITLE)
    await pg.press('#q','Enter')
    await pg.wait_for_selector('#browseGrid .pcard-link',timeout=10000)
    step('搜索',True,await pg.locator('#browseGrid .pcard').first.inner_text())
    # 3 play
    href=await pg.locator('#browseGrid .pcard-link').first.get_attribute('href')
    note('result href '+str(href))
    await pg.locator('#browseGrid .pcard-link').first.click()
    await pg.wait_for_timeout(5000)
    note('after click url '+pg.url)
    note('errors '+str(errors))
    note((await pg.locator('body').inner_text())[:300])
    await pg.wait_for_selector('#player',timeout=30000)
    await pg.wait_for_function("document.querySelector('#video') && (document.querySelector('#video').readyState >= 2 || document.querySelector('#video').currentTime > 0)",timeout=15000)
    try:
      await pg.wait_for_function("() => { const v=document.querySelector('#video'); return v && (!v.paused || v.currentTime > 0.1); }",timeout=5000)
    except Exception:
      await pg.click('#bigPlay')
      await pg.wait_for_function("() => { const v=document.querySelector('#video'); return v && (!v.paused || v.currentTime > 0.1); }",timeout=8000)
    step('播放',True,await pg.evaluate("(() => { const v=document.querySelector('#video'); return {paused:v.paused,t:v.currentTime,d:v.duration,src:v.currentSrc}; })()"))
    # 4 switch episode
    await pg.click('#pwEpList .ep[data-ep="1"]')
    await pg.wait_for_function("document.querySelector('#pwEpList .ep.on')?.dataset.ep === '1'",timeout=10000)
    await pg.wait_for_timeout(1200)
    step('切集',True,await pg.locator('#pwEpCount').inner_text())
    # 5 speed
    await pg.click('#btnGear')
    await pg.click('[data-pg-go="speed"]')
    await pg.click('#pgSpeedList [data-speed="1.5"]')
    await pg.wait_for_function("Math.abs(document.querySelector('#video').playbackRate - 1.5) < 0.01",timeout=5000)
    step('倍速',True,await pg.locator('#rateNum').inner_text())
    # 6 fullscreen
    await pg.click('#btnFull')
    await pg.wait_for_timeout(800)
    fs=await pg.evaluate("({fs:!!document.fullscreenElement, cls:document.querySelector('#player').className, label:document.querySelector('#btnFull').getAttribute('aria-label')})")
    if not (fs['fs'] or 'is-fullscreen' in fs['cls'] or 'is-webfull' in fs['cls']):
      await pg.click('#btnWebFull'); await pg.wait_for_timeout(400)
      fs=await pg.evaluate("({fs:!!document.fullscreenElement, cls:document.querySelector('#player').className, label:document.querySelector('#btnFull').getAttribute('aria-label')})")
    step('全屏',bool(fs['fs'] or 'is-fullscreen' in fs['cls'] or 'is-webfull' in fs['cls']),fs)
    if fs['fs']:
      await pg.evaluate("document.exitFullscreen && document.exitFullscreen()")
    elif 'is-webfull' in fs['cls']:
      await pg.evaluate("document.querySelector('#btnWebFull').click()")
    await pg.wait_for_timeout(700)
    after_fs=await pg.evaluate("({fs:!!document.fullscreenElement, cls:document.querySelector('#player').className})")
    out['after_exit_fullscreen']=after_fs
    step('退出全屏', not after_fs['fs'] and 'is-fullscreen' not in after_fs['cls'] and 'is-webfull' not in after_fs['cls'], after_fs)
    # 7 exit to history
    await pg.wait_for_timeout(1500)
    await pg.goto(BASE+'/library/history/',wait_until='domcontentloaded',timeout=30000)
    await pg.wait_for_timeout(1200)
    hist=await pg.locator('#historyList').inner_text()
    out['history_text']=hist
    out['mock_progress']=progress
    ok=('后会友期' in hist and ('第2集' in hist or '第1集' in hist or '2' in hist))
    step('退出看历史进度',ok,hist[:160])
    out['errors']=errors
    print(json.dumps(out,ensure_ascii=False,indent=2))
    await b.close()
asyncio.run(main())
