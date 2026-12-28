"""Local-only probes and target-episode correlation. Run via memcap 2048."""
import argparse
import importlib.util
import json
import subprocess
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('previous', ROOT/'docs/prewarm-stage-measure.py')
previous = importlib.util.module_from_spec(spec)
spec.loader.exec_module(previous)

INIT = r"""(() => {
 const events=window.__recheck=[];
 let serial=0, attached=null, mediaToken=0, activeMediaToken=0;
 const sources=new Map(), intents=new Map();
 const safe=raw=>{try {const u=new URL(raw,location.href);return {host:u.hostname,path:u.pathname,expiry:Object.fromEntries([...u.searchParams].filter(([k])=>/exp|deadline|timestamp/i.test(k)&&!/token|sign|auth/i.test(k)))};}catch{return {};}};
 const mark=window.__measureMark=(kind,detail={})=>{
   const row={kind,at:performance.timeOrigin+performance.now(),...detail};events.push(row);
   if(kind==='intent')intents.set(String(detail.targetEp),row);
   if(kind==='attach_source'&&detail.url){const source=sources.get(detail.url);attached={...row,url:detail.url,mediaToken:++mediaToken,...safe(detail.url),sourceAt:source?.at,requestId:source?.requestId,fromPrewarm:source?.reason==='prewarm'};activeMediaToken=attached.mediaToken;Object.assign(row,attached);}
   delete row.url;return row;
 };
 window.__curlSources=[];
 const nativeFetch=window.fetch;
 window.fetch=function(input,init){
   const u=new URL(input?.url||input,location.href);
   if(!u.pathname.endsWith('/api/play'))return nativeFetch.apply(this,arguments);
   const targetEp=Number(u.searchParams.get('ep')),requestId=++serial;
   const reason=window.__hboDetailPrefetchActive?'prewarm':intents.get(String(targetEp))?.reason||'initial';
   mark('resolve_request',{requestId,targetEp,reason,params:Object.fromEntries(u.searchParams)});
   init?.signal?.addEventListener('abort',()=>mark('resolve_abort',{requestId,targetEp,reason}),{once:true});
   const promise=nativeFetch.apply(this,arguments);
   promise.then(async response=>{
     const body=await response.clone().json().catch(()=>null);
     const row=mark('resolve_result',{requestId,targetEp,reason,status:response.status,provider:body?.provider,label:body?.line,quality:body?.quality,ok:!!body?.url,error:body?.error,...safe(body?.url||'')});
     if(body?.url)sources.set(body.url,row);
   },error=>mark('resolve_error',{requestId,targetEp,reason,error:String(error)}));
   return promise;
 };
 document.addEventListener('click',event=>{
   if(event.target.closest?.('[data-hbo-play]'))mark('click',{reason:'user'});
   if(event.target.closest?.('#nextPlayNow'))mark('click',{reason:'next'});
 },true);
 for(const kind of ['playing','error','loadedmetadata','waiting','stalled'])document.addEventListener(kind,event=>{
   if(event.target.id==='video'){
     const current=event.target.currentSrc||event.target.src||'';
     const sameSource=Boolean(attached?.mediaToken===activeMediaToken && attached?.url && (current && current===attached.url));
     mark(kind,{targetEp:sameSource?attached?.targetEp:null,generation:sameSource?attached?.generation:null,source:sameSource?attached:null,currentSrc:current,code:event.target.error?.code,message:event.target.error?.message,currentTime:event.target.currentTime});
   }
 },true);
 const XHR=window.XMLHttpRequest;
 window.XMLHttpRequest=class extends XHR{
   open(method,url,...rest){this.__url=String(url);return super.open(method,url,...rest);}
   send(...args){const url=this.__url;
     if(/\.(m3u8|ts|m4s|aac)([?#]|$)/i.test(url)){
       const source=attached;
       const request=mark('media_request',{mediaId:++serial,source,...safe(url),sourceAgeMs:source?.sourceAt?performance.timeOrigin+performance.now()-source.sourceAt:null,url});
       this.addEventListener('loadend',()=>{
         mark('media_response',{mediaId:request.mediaId,status:this.status,requestAt:request.at,source,...safe(url)});
         if(this.status>=400)window.__curlSources.push({url,status:this.status,requestAt:request.at,source,...safe(url),sourceAgeMs:request.sourceAgeMs});
       });
     }return super.send(...args);
   }
 };
})();"""

def instrument(route):
    response=route.fetch()
    text=response.text()
    if '/src/play-resolve-dedupe.js' in route.request.url:
        text=text.replace("!window.__dedupeTimingEnabled", "false")
    if '/src/pages/player.js' in route.request.url:
        signature="async function play(idx, autoplay = true, requestedLine = '', { fromEpisode = null, preferred = '' } = {}) {"
        text=text.replace(signature,signature+"\nwindow.__measureMark?.('intent',{targetEp:Number(idx),reason:requestedLine?'switch':(fromEpisode==null?'user':'next'),requestedLine,preferred,generation:playGeneration+1});")
        signature="function attach(url, kind = '', onFatal = () => {}, onAttached = () => {}) {"
        text=text.replace(signature,signature+"\nif (url) window.__measureMark?.('attach_source',{url,targetEp:Number(ep.idx),generation:playGeneration,provider:currentProvider,label:currentSource?.label});")
    route.fulfill(response=response,body=text)

def source_count(show_id,ep):
    escaped=show_id.replace("'","''")
    return previous.d1(f"SELECT COUNT(*) AS n FROM sources WHERE show_id='{escaped}' AND ep_idx={int(ep)}")[0]['n']

def run_case(browser,sample,mode,base):
    result={**sample,'mode':mode,'base':base,'events':[],'errors':[],'curl':[]}
    context=browser.new_context(viewport={'width':1280,'height':720},service_workers='block')
    context.add_init_script(INIT)
    page=context.new_page()
    page.add_init_script("window.__dedupeTimingEnabled=true")
    page.route('**/src/**',instrument)
    page.on('pageerror',lambda error:result['errors'].append(str(error)))
    try:
        result['sourcesBefore']=source_count(sample['id'],sample['current'] if mode=='detail' else sample['next'])
        page.goto(f"{base}/player/?id={sample['id']}&ep={sample['current']}&debug_play_timing=1&debug_dedupe=1",wait_until='domcontentloaded',timeout=60000)
        page.wait_for_selector('[data-hbo-play]:visible',timeout=45000)
        page.wait_for_function("window.__recheck.some(e=>e.kind==='resolve_request')",timeout=45000)
        if mode=='detail':
            page.wait_for_timeout(5000)
            result['targetEp']=sample['current']
            page.locator('[data-hbo-play]:visible').first.click(timeout=20000)
        elif mode=='detail_overlap':
            page.wait_for_function("window.__recheck.some(e=>e.kind==='resolve_request'&&e.reason==='prewarm')",timeout=45000)
            page.wait_for_timeout(250)
            result['targetEp']=sample['current']
            page.locator('[data-hbo-play]:visible').first.click(timeout=20000)
        else:
            page.locator('[data-hbo-play]:visible').first.click(timeout=20000)
            page.wait_for_function("window.__recheck.some(e=>e.kind==='playing')",timeout=60000)
            actual=page.evaluate("()=>{const a=Number(document.querySelector('.ep.on').dataset.ep);return [...document.querySelectorAll('.ep[data-ep]')].map(e=>Number(e.dataset.ep)).filter(e=>e>a).sort((a,b)=>a-b)[0]}")
            result['targetEp']=actual
            if actual!=sample['next']:
                raise RuntimeError(f"next target mismatch {actual} != {sample['next']}")
            page.evaluate("()=>{const v=document.querySelector('#video');v.currentTime=Math.max(0,v.duration-9);}")
            page.wait_for_selector('#nextPlayNow:visible',timeout=20000)
            page.locator('#nextPlayNow').click(timeout=20000)
        reason='user' if mode in ['detail','detail_overlap'] else 'next'
        page.wait_for_function("([ep,reason])=>{const a=window.__recheck;const c=a.filter(e=>e.kind==='click'&&e.reason===reason).at(-1);const i=a.filter(e=>e.kind==='intent'&&e.targetEp===ep&&(reason==='user'||e.at>=c?.at)).at(-1);return i&&a.some(e=>e.kind==='playing'&&e.targetEp===ep&&e.generation===i.generation&&e.at>=c.at)}",arg=[result['targetEp'],reason],timeout=60000)
        result['playTimingEvents']=page.evaluate('window.__playTimingEvents||[]')
    except Exception as error:
        result['failure']=str(error)[:500]
    finally:
        try:
            result['events']=page.evaluate('window.__recheck')
            result['playTimingEvents']=page.evaluate('window.__playTimingEvents||[]')
            ua=page.evaluate('navigator.userAgent')
            checked=set()
            for source in page.evaluate('window.__curlSources'):
                url=source.pop('url')
                if url in checked:
                    continue
                checked.add(url)
                check=subprocess.run(['curl.exe','-sS','--max-time','15','-o','NUL','-w','%{http_code} %{size_download}','-H','Range: bytes=0-1023','-e',page.url,'-A',ua,url],capture_output=True,text=True,encoding='utf-8',errors='replace')
                result['curl'].append({**source,'checkedAt':time.time()*1000,'statusBytes':check.stdout,'exit':check.returncode})
        finally:
            context.close()
    return result

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--mode',choices=['detail','detail_overlap','next'],required=True)
    parser.add_argument('--base',default='http://127.0.0.1:18765')
    parser.add_argument('--out',required=True)
    parser.add_argument('--samples')
    parser.add_argument('--limit',type=int,default=10)
    args=parser.parse_args()
    old=json.loads((ROOT/'docs/prewarm-stage-measurements.json').read_text(encoding='utf-8'))
    samples=json.loads(Path(args.samples).read_text(encoding='utf-8')) if args.samples else [r for r in old['results'] if r['mode']=='detail']
    payload={'results':[],'method':{'memcapMB':2048,'muted':True,'freshContexts':True,'base':args.base}}
    with sync_playwright() as p:
        browser=p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe',headless=True,proxy={'server':'http://127.0.0.1:8202','bypass':'127.0.0.1,localhost'},args=['--mute-audio'])
        try:
            for sample in samples[:args.limit]:
                row=run_case(browser,{k:sample[k] for k in ['id','title','current','next']},args.mode,args.base)
                payload['results'].append(row)
                Path(args.out).write_text(json.dumps(payload,ensure_ascii=False,indent=2),encoding='utf-8')
                print(json.dumps({'title':row['title'],'failure':row.get('failure'),'events':len(row['events'])},ensure_ascii=True),flush=True)
        finally:
            browser.close()

if __name__=='__main__':
    main()
