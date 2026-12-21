import {execFileSync,execSync} from 'node:child_process'
import {writeFileSync} from 'node:fs'
const BASE='https://kanju-api-staging.kenzhao123.workers.dev'
function curlj(url){const out=execFileSync('curl',['-sS','-m','120',url],{encoding:'utf8',maxBuffer:8*1024*1024});return JSON.parse(out||'{}')}
function curlCode(url,extra=[]){try{return execFileSync('curl',['-sS','-m','30','-o','/dev/null','-w','%{http_code}',...extra,url],{encoding:'utf8'})}catch(e){return 'ERR'}}
const hot=[]
for(const cat of ['tv','movie','anime']){const j=curlj(`${BASE}/api/list?cat=${cat}&sort=heat&page=1&limit=10`);for(const it of j.items||[])hot.push({cat,id:it.id,title:it.title})}
console.log('hot',hot.length)
if(!process.env.SKIP_CLEAR){const inList=hot.map(h=>`'${h.id.replaceAll("'","''")}'`).join(',')
writeFileSync('C:/Users/kenzh/Documents/worktrees/kanju-relay-probe-budget/outputs/clear-ep0.sql',`DELETE FROM sources WHERE ep_idx=0 AND show_id IN (${inList});`)
execSync('npx wrangler d1 execute kanju-db --remote --file C:/Users/kenzh/Documents/worktrees/kanju-relay-probe-budget/outputs/clear-ep0.sql',{cwd:'C:/Users/kenzh/Documents/worktrees/kanju-relay-probe-budget/worker/api',encoding:'utf8',stdio:'pipe'})}
console.log('sources ep0 cleared for 30 shows')
const rows=[]
for(const h of hot){
  const s=Date.now(); let j={}
  try{j=curlj(`${BASE}/api/play?show=${encodeURIComponent(h.id)}&ep=0`)}catch(e){j={error:String(e).slice(0,80)}}
  const ms=Date.now()-s
  const range=j.url?curlCode(j.url,['-H','Range: bytes=0-65535','-I']):''
  rows.push({...h,ms,err:j.error||'',prov:j.provider||'',line:j.line||'',has:!!j.url,range,verified:j.verified})
  console.log(`${h.cat} ${h.title}: ${ms}ms url=${!!j.url} range=${range} ${j.provider||''}/${j.line||''} err=${j.error||''}`)
}
const ok=rows.filter(r=>r.has), times=rows.map(r=>r.ms).sort((a,b)=>a-b)
console.log('SUMMARY total',rows.length,'gotUrl',ok.length,'rangeOk',ok.filter(r=>r.range==='200'||r.range==='206').length,'err1102',rows.filter(r=>/1102/.test(r.err)).length)
console.log('timesMs sorted',JSON.stringify(times))
console.log('median',times[15],'max',times[times.length-1])
console.log('official',ok.filter(r=>/官方|official/i.test(r.line)).length)
console.log('failed',JSON.stringify(rows.filter(r=>!r.has).map(r=>({t:r.title,err:r.err,ms:r.ms}))))
