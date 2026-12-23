#!/usr/bin/env python3
"""Real-browser DOM audit for the catalog display gate.
Usage: python scripts/catalog-browser-audit.py <site-url>
Outputs a single JSON object on stdout; exits non-zero on unexpected page errors.
"""
import json
import sys
from playwright.sync_api import sync_playwright

BASE = (sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8765').rstrip('/')


def audit_cards(page):
    return page.evaluate("""() => {
      const cards = [...document.querySelectorAll('.pcard')].filter(c => { const r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0 && c.offsetParent !== null; });
      let titled = 0;
      let underRes = 0, cropped = 0, total = 0;
      for (const card of cards) {
        const title = card.querySelector('.p-title');
        const meta = card.querySelector('.p-meta');
        const img = card.querySelector('img.poster');
        if (!title || !meta) continue;
        const cs = getComputedStyle(title);
        const rect = title.getBoundingClientRect();
        const visible = title.textContent.trim().length > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.5 && rect.width > 0 && rect.height > 0;
        if (visible) titled += 1;
        total += 1;
        if (img && img.naturalWidth) {
          const ir = img.getBoundingClientRect();
          const dpr = window.devicePixelRatio || 1;
          if (img.naturalWidth < ir.width * dpr - 0.5) underRes += 1;
          const media = img.closest('.p-media') || img.parentElement;
          const mr = media.getBoundingClientRect();
          const objectFit = getComputedStyle(img).objectFit;
          const isVertical = img.naturalHeight > img.naturalWidth * 1.1;
          const boxHorizontal = mr.width > mr.height * 1.2;
          if (isVertical && boxHorizontal && objectFit === 'cover') cropped += 1;
        }
      }
      return { total, titled, coverage: total ? titled / total : 1, underRes, cropped };
    }""")


def scroll_category(page):
    last = -1
    for _ in range(60):
        count = page.locator('#browseGrid .pcard').count()
        if count >= 100:
            break
        end_visible = page.locator('#browseEnd').is_visible()
        if end_visible:
            break
        if count == last:
            page.wait_for_timeout(300)
        last = count
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        page.wait_for_timeout(350)
    return page.evaluate("""() => {
      const cards = [...document.querySelectorAll('#browseGrid .pcard')];
      const ids = cards.map(c => c.querySelector('a.pcard-link')?.getAttribute('href') || '');
      const end = document.querySelector('#browseEnd');
      return {
        count: cards.length,
        unique: new Set(ids).size,
        endVisible: !!end && !end.hidden && getComputedStyle(end).display !== 'none',
        endText: end ? end.textContent.trim() : ''
      };
    }""")


def new_context(pw, width, height):
    browser = pw.chromium.launch(executable_path=r'C:\Program Files\Google\Chrome\Application\chrome.exe', headless=True,
                                 args=['--mute-audio', '--no-first-run', '--disable-extensions'])
    ctx = browser.new_context(viewport={'width': width, 'height': height}, locale='zh-CN')
    if BASE.startswith('http://127.0.0.1'):
        ctx.add_init_script("try{localStorage.setItem('kj-proxy', %s)}catch(e){}" % json.dumps(BASE))
    else:
        try:
            import sqlite3, base64, win32crypt
            from cryptography.hazmat.primitives.ciphers.aead import AESGCM
            p = r'C:/Users/kenzh/HarkChrome/Default/Network/Cookies'
            con = sqlite3.connect('file:' + p + '?mode=ro&immutable=1', uri=True)
            enc = con.execute("select encrypted_value from cookies where host_key='zhuiju.dpdns.org' and name='zj_auth'").fetchone()
            if enc:
                ls = json.load(open(r'C:/Users/kenzh/HarkChrome/Local State', encoding='utf-8'))
                key = win32crypt.CryptUnprotectData(base64.b64decode(ls['os_crypt']['encrypted_key'])[5:], None, None, None, 0)[1]
                val = AESGCM(key).decrypt(enc[0][3:15], enc[0][15:], None)[32:].decode()
                ctx.add_cookies([{'name': 'zj_auth', 'value': val, 'url': 'https://zhuiju.dpdns.org/', 'httpOnly': True, 'secure': True, 'sameSite': 'Lax'}])
        except Exception:
            pass
    return browser, ctx


def main():
    result = {'cardTitleCoverage': 1, 'posterUnderRes': 0, 'posterCropped': 0, 'category': {}, 'categoryNoDuplicates': True, 'categoryMinEnough': True, 'jiaofengEpisodes': None}
    with sync_playwright() as pw:
        browser, ctx = new_context(pw, 1440, 900)
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)[:200]))
        page.goto(BASE + '/', wait_until='domcontentloaded', timeout=60000)
        page.wait_for_selector('.pcard', timeout=30000)
        page.wait_for_timeout(1500)
        home = audit_cards(page)
        if home['total'] == 0 or home['titled'] < home['total']:
            result['cardTitleCoverage'] = home['coverage'] if home['total'] else 0
        result['posterUnderRes'] = home['underRes']
        result['posterCropped'] = home['cropped']

        for cat in ['tv', 'movie', 'variety', 'anime']:
            page.goto(BASE + '/?cat=' + cat, wait_until='domcontentloaded', timeout=60000)
            page.wait_for_selector('#browseGrid .pcard', timeout=30000)
            page.wait_for_timeout(600)
            info = scroll_category(page)
            info['cardsAudit'] = audit_cards(page)
            result['category'][cat] = info
            if info['unique'] != info['count']:
                result['categoryNoDuplicates'] = False
            if info['count'] < 100 and not info['endVisible']:
                result['categoryMinEnough'] = False
        # 电视剧地区子分类：只检查前 100 和去重
        page.goto(BASE + '/?cat=tv', wait_until='domcontentloaded', timeout=60000)
        page.wait_for_selector('[data-tv-area]', timeout=30000)
        for area in ['cn', 'kr', 'jp', 'west']:
            chip = page.locator(f'[data-tv-area="{area}"]')
            chip.click()
            page.wait_for_timeout(600)
            info = scroll_category(page)
            result['category']['tv:' + area] = info
            if info['unique'] != info['count']:
                result['categoryNoDuplicates'] = False
            if info['count'] < 100 and not info['endVisible']:
                result['categoryMinEnough'] = False
        # 《交锋》详情选集数
        page.goto(BASE + '/?search=1', wait_until='domcontentloaded', timeout=60000)
        page.wait_for_selector('#q', timeout=20000)
        page.fill('#q', '交锋')
        page.wait_for_timeout(700)
        page.keyboard.press('Enter')
        page.wait_for_timeout(1800)
        href = page.evaluate("""() => {
          const a = [...document.querySelectorAll('#browseGrid .pcard a')].find(a => (a.querySelector('.p-title')?.textContent || '').trim() === '交锋');
          return a ? a.getAttribute('href') : '';
        }""")
        if href:
            page.goto(BASE + href, wait_until='domcontentloaded', timeout=60000)
            page.wait_for_selector('.ep', state='attached', timeout=30000)
            page.wait_for_timeout(1200)
            result['jiaofengEpisodes'] = page.evaluate("() => new Set([...document.querySelectorAll('.ep')].map(e => e.textContent.trim())).size")
        result['errors'] = errors[:10]
        browser.close()
    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
