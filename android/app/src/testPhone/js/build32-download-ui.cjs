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
function context(extra={}) { return vm.createContext({ URLSearchParams, URL, Promise, Math, String, Number, ...extra }); }
test('title excludes nested year and area but preserves title years', () => {
  const titleNode = {textContent:'谷雨2026 · 中国大陆', cloneNode(){return {textContent:'谷雨2026 · 中国大陆',querySelectorAll(){return [{remove(){this.parent.textContent='谷雨'},parent:this}]}}}};
  const ctx = context({window:{location:{search:'?id=guyu'}}, document:{title:'谷雨 - 阿噗影视',querySelector(selector){if(selector.includes('title')||selector.includes('h1'))return titleNode;return null;},getElementById(){return null;}},episodeTotal(){return 32;}});
  vm.runInContext(fn('showMeta'),ctx);
  assert.equal(ctx.showMeta().title,'谷雨');
  titleNode.textContent='重返1997';titleNode.cloneNode=()=>({textContent:'重返1997',querySelectorAll:()=>[]});
  assert.equal(ctx.showMeta().title,'重返1997');
});
test('android failed snapshot maps zero based key to retry text', () => {
  const ctx=context({queueTasks:[{id:'failed0',showId:'guyu',epKey:0,status:'failed'}],dlDownloaded:()=>false});
  vm.runInContext(fn('dlTaskState')+'\n'+fn('dlStateText'),ctx);
  assert.equal(ctx.dlStateText('guyu','0'),'失败 · 点一下重试');
});
test('android request reaches native resolver even when web resolution fails', async () => {
  const posts=[];let webCalls=0;
  const ctx=context({androidHost:true,androidSupportsNativeAction:()=>true,nativeDownloadUnavailable(){},showMeta:()=>({id:'guyu',title:'谷雨',cover:'',total:2}),currentLine:()=>'',epNodes:()=>[{dataset:{ep:'0'},textContent:'第1集'}],rememberBatchShow(){},isDeletedEpisode:()=>false,clearDeletedEpisode(){},epKeyOf:n=>String(n.dataset.ep),epLabelOf:n=>n.textContent,safeName:x=>x,saveQueue(){},renderDownloadLibrary(){},syncDownloadPage(){},announce(){},resolveEpisodeUrl(){webCalls++;return Promise.resolve({reason:'片源未通过站内验证或已过期'});},postNative:p=>posts.push(p),queueTasks:[],extensionOf:()=>'.mp4'});
  vm.runInContext(fn('startBatch'),ctx);
  const count=await ctx.startBatch([{dataset:{ep:'0'},textContent:'第1集'}]);
  assert.equal(count,1);assert.equal(webCalls,0);assert.equal(posts.length,1);
  assert.equal(posts[0].action,'downloadBatch');assert.equal(posts[0].items[0].epKey,'0');
  assert.equal(posts[0].show.title,'谷雨');
});
test('failed tile retries exact persisted native task instead of reenqueuing', () => {
  const posts=[];let batches=0;
  const ctx=context({androidHost:true,epNodes:()=>[{dataset:{ep:'0'},textContent:'第1集'}],epKeyOf:n=>String(n.dataset.ep),dlTaskState:()=>({id:'failed0',status:'failed'}),dlShowId:()=> 'guyu',dlDownloadedEntry:()=>null,postNative:p=>posts.push(p),startBatch:()=>batches++});
  vm.runInContext(fn('startEpisodeDownload'),ctx);
  assert.equal(ctx.startEpisodeDownload('0'),true);assert.equal(batches,0);
  assert.equal(posts[0].action,'downloadControl');assert.equal(posts[0].id,'failed0');assert.equal(posts[0].command,'retry');
});
