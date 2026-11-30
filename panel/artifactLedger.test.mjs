import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild-wasm';

const panel = path.dirname(fileURLToPath(import.meta.url));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => {resolve=a;reject=b;}); return {promise,resolve,reject}; };
function fixture(device='device-a') {
  const source = {deviceId:device,ownershipKey:device,bundleId:'com.fixture',processGeneration:device+'-g',pid:device==='device-a'?101:202};
  return {ok:true,origin:'pc-observed-receipts',phoneStateAuthoritative:false,indexPath:'PC/ledger.json',cachePath:'PC/cache',warning:'',
    budget:{maxTasks:256,maxArtifacts:512,maxIndexBytes:2097152,maxCacheBytes:268435456,maxArtifactBytes:134217728},
    tasks:[{id:'1'.repeat(32),mode:'bin',state:'done',source,ready:{bin:'fixture.bin'},deviceAccepted:true,evidence:'device-start-receipt',createdAt:100,observedAt:101,artifacts:[]}],
    artifacts:[{id:'2'.repeat(32),taskId:null,taskCorrelation:'not-provided-by-device',kind:'bin',filename:'fixture.bin',sha256:'a'.repeat(64),bytes:4,cacheAvailable:true,cacheState:'cached',cacheAvailability:'present-unchecked',contentType:'application/octet-stream',downloadedAt:101,source}]};
}
function binary() {return new Response(new Uint8Array([0,255,13,10]),{headers:{'X-IDH-Artifact-Source':'pc-verified-cache','X-IDH-Artifact-Sha256':'a'.repeat(64)}});}
async function withLedger(action, options={}) {
  const directory=await mkdtemp(path.join(os.tmpdir(),'idh-artifact-ledger-')),output=path.join(directory,'ledger.mjs');
  const component=path.join(process.env.IDH_ARTIFACT_SOURCE_ROOT||panel,'src/components/ArtifactLedger.ts');
  await esbuild.build({stdin:{contents:`import Component from ${JSON.stringify(component)};import {createRenderer,nextTick,proxyRefs} from 'vue';export {Component,createRenderer,nextTick,proxyRefs};`,resolveDir:panel,loader:'ts'},
    outfile:output,bundle:true,platform:'node',format:'esm',alias:{vue:path.join(panel,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},
    define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},logLevel:'silent'});
  const keys=['fetch','document','window','location','localStorage'],saved=Object.fromEntries(keys.map(k=>[k,globalThis[k]]));
  const downloads=[],signals=[],intervals=new Map();let timer=0,app,c;
  globalThis.document={querySelector:()=>null,body:{appendChild(){}},createElement:()=>({href:'',download:'',click(){downloads.push(this.download);},remove(){}})};
  globalThis.window={addEventListener(){},removeEventListener(){},setInterval:fn=>{intervals.set(++timer,fn);return timer;},clearInterval:id=>intervals.delete(id),setTimeout:fn=>{fn();return 1;}};
  globalThis.location={origin:'http://fixture',hash:''};globalThis.localStorage={getItem:()=>null,setItem(){}};
  globalThis.fetch=async(url,init={})=>{
    signals.push(init.signal);if(options.fetch)return options.fetch(url,init);
    const device=new Headers(init.headers).get('X-IDH-Device');return String(url).endsWith('/download')?binary():Response.json(fixture(device));
  };
  try {
    const m=await import(pathToFileURL(output));const setup=m.Component.setup;
    m.Component.setup=(props,context)=>{c=setup(props,context);return ()=>null;};
    const renderer=m.createRenderer({createComment:()=>({}),insert(){},remove(){},parentNode:()=>null,nextSibling:()=>null,createElement:()=>({}),createText:()=>({}),setText(){},setElementText(){},patchProp(){}});
    app=renderer.createApp(m.Component,{deviceId:'device-a',bundleId:'com.fixture',generation:'device-a-g',pid:101,ownershipKey:'device-a'});app.mount({});
    const props=app._instance.props,settle=async()=>{for(let i=0;i<6;i++){await new Promise(resolve=>setImmediate(resolve));await m.nextTick();}};
    await settle();await action({c,props,settle,downloads,signals,intervals,unmount(){app.unmount();app=null;},render:()=>m.Component.render.call(m.proxyRefs(c))});
  } finally {app?.unmount();for(const k of keys){if(saved[k]===undefined)delete globalThis[k];else globalThis[k]=saved[k];}await rm(directory,{recursive:true,force:true});}
}

test('actual ledger loads real-shaped local history, verifies source copy and preserves binary bytes',async()=>{
 await withLedger(async({c,downloads})=>{assert.equal(c.history.value.origin,'pc-observed-receipts');assert.equal(c.history.value.tasks.length,1);
   await c.download(c.history.value.artifacts[0]);assert.deepEqual(downloads,['fixture.bin']);assert.match(c.notice.value,/不代表已确认磁盘保存/);});
});

test('empty, failed and corrupt-index HTTP states remain explicit and do not invent files',async()=>{
 for(const kind of ['empty','failed','corrupt'])await withLedger(async({c,downloads})=>{
   if(kind==='corrupt'){assert.match(c.error.value,/artifact_index_corrupt/);assert.equal(c.history.value,null);}
   else if(kind==='empty')assert.deepEqual(c.history.value.tasks,[]);
   else {assert.equal(c.history.value.tasks[0].state,'failed');assert.equal(c.stateLabel(c.history.value.tasks[0]),'失败');}
   assert.deepEqual(downloads,[]);
 },{fetch:async()=>{if(kind==='corrupt')return Response.json({error:'artifact_index_corrupt'},{status:409});const data=fixture();if(kind==='empty'){data.tasks=[];data.artifacts=[];}else{data.tasks[0].state='failed';data.tasks[0].error='disk full';data.tasks[0].artifacts=[];}return Response.json(data);}});
});

test('same-bundle device switch aborts old history and ignores late A after B',async()=>{
 const old=deferred();let first=true;
 await withLedger(async({c,props,signals,settle})=>{
   props.deviceId='device-b';props.ownershipKey='device-b';assert.equal(c.history.value,null);await settle();assert.equal(signals[0].aborted,true);
   assert.equal(c.history.value.tasks[0].source.deviceId,'device-b');old.resolve(Response.json(fixture('device-a')));await settle();
   assert.equal(c.history.value.tasks[0].source.deviceId,'device-b');
 },{fetch:async(url,init)=>{if(first){first=false;return old.promise;}return Response.json(fixture(new Headers(init.headers).get('X-IDH-Device')));}});
});

test('late old cache download after target switch never creates a saved file',async()=>{
 const old=deferred();let downloadSignal;
 await withLedger(async({c,props,settle,downloads})=>{
   const pending=c.download(c.history.value.artifacts[0]);await settle();props.deviceId='device-b';props.ownershipKey='device-b';await settle();
   assert.equal(downloadSignal.aborted,true);old.resolve(binary());await pending;assert.deepEqual(downloads,[]);assert.equal(c.downloading.value,'');
 },{fetch:async(url,init)=>{if(String(url).endsWith('/download')){downloadSignal=init.signal;return old.promise;}return Response.json(fixture(new Headers(init.headers).get('X-IDH-Device')));}});
});

test('cache missing and wrong SHA receipt cannot trigger download and retain failure message',async()=>{
 for(const kind of ['missing','sha','bytes'])await withLedger(async({c,downloads})=>{
   await c.download(c.history.value.artifacts[0]);assert.deepEqual(downloads,[]);assert.ok(c.error.value);assert.equal(c.downloading.value,'');
 },{fetch:async(url)=>{if(!String(url).endsWith('/download'))return Response.json(fixture());
   if(kind==='missing')return Response.json({error:'artifact_cache_missing'},{status:404});
   return new Response(kind==='bytes'?new Uint8Array([1]):new Uint8Array([0,255,13,10]),{headers:{'X-IDH-Artifact-Source':'pc-verified-cache','X-IDH-Artifact-Sha256':kind==='sha'?'b'.repeat(64):'a'.repeat(64)}});
 }});
});

test('stale generation/offline exposes only PC recovery; restarted running remains unconfirmed',async()=>{
 await withLedger(async({c,props})=>{const row=c.history.value.tasks[0];props.generation='new-generation';assert.match(c.sourceLabel(row),/原进程已失效/);
   props.generation='';assert.match(c.sourceLabel(row),/手机来源未确认/);row.state='unconfirmed';assert.match(c.stateLabel(row),/未确认/);});
});

test('unmount cancels active reads and future polling; late response cannot refill history',async()=>{
 const held=deferred();await withLedger(async({c,signals,unmount,settle,intervals})=>{
   unmount();assert.equal(signals[0].aborted,true);assert.equal(intervals.size,0);held.resolve(Response.json(fixture()));await settle();assert.equal(c.history.value,null);
 },{fetch:async()=>held.promise});
});

test('actual cached-download timeout is explicit and does not mark browser save success',async()=>{
 const saved=globalThis.setTimeout, timers=[];globalThis.setTimeout=(fn,ms,...args)=>{if(ms===30000){timers.push(fn);return saved(()=>{},60000).unref();}return saved(fn,ms,...args);};
 try {await withLedger(async({c,settle,downloads})=>{
   const pending=c.download(c.history.value.artifacts[0]);await settle();assert.equal(timers.length,1);timers[0]();await pending;
   assert.deepEqual(downloads,[]);assert.equal(c.notice.value,'');assert.match(c.error.value,/cache_download_timeout/);
 },{fetch:async(url,init)=>String(url).endsWith('/download')?new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true})):Response.json(fixture())});}
 finally {globalThis.setTimeout=saved;}
});

test('explicit cancellation stops only the PC download and never claims device task cancellation',async()=>{
 await withLedger(async({c,settle,downloads})=>{
   const pending=c.download(c.history.value.artifacts[0]);await settle();c.cancelDownload();await pending;
   assert.deepEqual(downloads,[]);assert.match(c.error.value,/已取消本机下载；手机任务不受影响/);assert.equal(c.notice.value,'');
 },{fetch:async(url,init)=>String(url).endsWith('/download')?new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true})):Response.json(fixture())});
});

test('actual render keeps verified files outside a later failed task and discloses missing correlation',async()=>{
 const text=v=>typeof v==='string'?v:Array.isArray(v)?v.map(text).join(''):v&&typeof v==='object'?text(v.children):'';
 const find=(v,tag)=>Array.isArray(v)?v.flatMap(x=>find(x,tag)):v&&typeof v==='object'?[...(v.type===tag?[v]:[]),...find(v.children,tag)]:[];
 await withLedger(async({c,render,downloads})=>{
  const node=render();assert.match(text(node),/已验证文件/);assert.match(text(node),/无已证实任务关联/);
  assert.ok(find(node,'article').every(row=>!text(row).includes('fixture.bin')));
  assert.equal(c.history.value.artifacts[0].taskId,null);await c.download(c.history.value.artifacts[0]);assert.deepEqual(downloads,['fixture.bin']);
 },{fetch:async url=>{if(String(url).endsWith('/download'))return binary();const data=fixture();data.tasks[0].state='failed';data.tasks[0].error='new request rejected';return Response.json(data);}});
});

test('USB history from an old port downloads through selected registered connection, never client ownership',async()=>{
 const calls=[];await withLedger(async({c,props,settle,downloads})=>{
  props.deviceId='device-a-new-port';await settle();assert.equal(c.history.value.artifacts[0].source.deviceId,'device-a');
  await c.download(c.history.value.artifacts[0]);assert.deepEqual(downloads,['fixture.bin']);
  const call=calls.find(x=>x.url.endsWith('/download'));assert.equal(call.device,'device-a-new-port');assert.equal(call.owner,null);assert.doesNotMatch(call.url,/ownershipKey/);
 },{fetch:async(url,init)=>{const headers=new Headers(init.headers);calls.push({url:String(url),device:headers.get('X-IDH-Device'),owner:headers.get('X-IDH-Ownership')});return String(url).endsWith('/download')?binary():Response.json(fixture('device-a'));}});
});

test('primary ledger keeps file name size time download while all provenance remains in closed details',async()=>{
 const visible=v=>typeof v==='string'?v:Array.isArray(v)?v.map(visible).join(''):v&&typeof v==='object'?
  v.type==='details'?visible(Array.isArray(v.children)?v.children.filter(x=>x?.type==='summary'):[]):visible(v.children):'';
 const all=v=>typeof v==='string'?v:Array.isArray(v)?v.map(all).join(''):v&&typeof v==='object'?all(v.children):'';
 await withLedger(async({render})=>{
  const node=render(),primary=visible(node),full=all(node);
  assert.match(primary,/fixture.bin/);assert.match(primary,/下载本机副本/);
  assert.doesNotMatch(primary,/PC 回执索引|设备标识归属|SHA-256|device-a-g|原始来源/);
  assert.match(full,/PC 回执索引/);assert.match(full,/SHA-256/);assert.match(full,/device-a-g/);assert.match(full,/无已证实任务关联/);
 });
});
