import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse, compileScript } from '@vue/compiler-sfc';
import * as esbuild from 'esbuild-wasm';
import { clone, fixture, update, deferred } from './boardCaptureFixture.mjs';

const panel=path.dirname(fileURLToPath(import.meta.url)),temporary=await mkdtemp(path.join(os.tmpdir(),'idh-board-component-'));
const filename=path.join(panel,'src/components/BoardCaptureControl.vue'),output=path.join(temporary,'component.mjs');
const {descriptor}=parse(await readFile(filename,'utf8'),{filename});
const script=compileScript(descriptor,{id:'board-behavior'}).content;
await esbuild.build({stdin:{contents:script+"\nimport {createRenderer,nextTick} from 'vue';\nimport {rememberSettingsDraft} from '../captureSettings';\nexport {store,createRenderer,nextTick,rememberSettingsDraft};",sourcefile:filename+'.ts',resolveDir:path.dirname(filename),loader:'ts'},outfile:output,bundle:true,format:'esm',platform:'node',alias:{vue:path.join(panel,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},logLevel:'silent'});
let number=0;
async function until(predicate){for(let i=0;i<100;i++){if(predicate())return;await new Promise(setImmediate);}assert.fail('expected reactive state did not settle');}
async function withBoard(action,custom={}){
 const names=['document','location','localStorage','fetch'],previous=Object.fromEntries(names.map(n=>[n,globalThis[n]])),storage=new Map();let app;
 globalThis.location={origin:'http://localhost:18766',hash:''};globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v))};
 globalThis.document={visibilityState:'visible',querySelector:()=>null,addEventListener(){},removeEventListener(){},
  createElement:()=>({style:{},content:{},setAttribute(){},remove(){},appendChild(){}})};
 const snapshots=new Map([['A',fixture()],['B',fixture()]]),posts=[],reads=[];let readHook=custom.read,writeHook=custom.write;
 globalThis.fetch=async(url,init={})=>{
  const device=new Headers(init.headers).get('X-IDH-Device');
  if(String(url).includes('/settings')){
   if(init.method==='POST'){
    const body=JSON.parse(init.body);posts.push({device,body:clone(body)});
    assert.equal(body.deviceId,device);assert.deepEqual(body.processGenerations,snapshots.get(device).processGenerations);
    const result=writeHook?await writeHook({device,body,snapshots}):update(snapshots.get(device),body.settings,'saved-'+posts.length);
    if(result instanceof Response)return result;snapshots.set(device,clone(result));return Response.json(result);
   }
   reads.push(device);const result=readHook?await readHook({device,snapshots}):clone(snapshots.get(device));
   return result instanceof Response?result:Response.json(result);
  }
  return Response.json({events:[],apps:[]});
 };
 try{
  const m=await import(pathToFileURL(output)+'?case='+(++number));let c;
  const setup=m.default.setup;m.default.setup=(props,context)=>{c=setup(props,context);return()=>null;};
  m.store.devices=[{key:'A',id:'A',address:'http://phone-a',label:'A',online:true,selected:true},{key:'B',id:'B',address:'http://phone-b',label:'B',online:true,selected:false}];
  m.store.selectedDeviceKey='A';m.store.chosenPkg='com.fixture';m.store.devicesFailed=false;
  const renderer=m.createRenderer({createComment:()=>({}),insert(){},remove(){},parentNode:()=>null,nextSibling:()=>null,createElement:()=>({}),createText:()=>({}),setText(){},setElementText(){},patchProp(){}});
  app=renderer.createApp(m.default,{kind:'crypto'});app.mount({});
  await action({m,c,snapshots,posts,reads,until,setRead:fn=>readHook=fn,setWrite:fn=>writeHook=fn});
 }finally{app?.unmount();for(const n of names){if(previous[n]===undefined)delete globalThis[n];else globalThis[n]=previous[n];}}
}

test('real SFC writes scoped CAS settings, pauses and restores previous groups without touching leaves',async()=>{
 await withBoard(async({c,posts,snapshots,until})=>{
  await until(()=>!c.loading.value);assert.equal(c.state.value.checked,true);const original=clone(snapshots.get('A').settings);
  await c.toggle(false);assert.equal(c.state.value.label,'已暂停');assert.equal(c.state.value.disabled,false);
  assert.equal(posts.length,1);assert.equal(posts[0].device,'A');assert.equal(posts[0].body.revision,'r1');
  await c.toggle(true);assert.equal(c.state.value.checked,true);assert.deepEqual(snapshots.get('A').settings,original);
 });
});

test('real SFC dirty draft disables master and leaves draft untouched',async()=>{
 await withBoard(async({m,c,posts,until})=>{
  await until(()=>!c.loading.value);const original=fixture().settings,draft=clone(original);draft.logging.maxEntries=123;
  m.rememberSettingsDraft('A\0com.fixture',{revision:'r1',base:original,settings:draft,processGenerations:['g1']});
  await m.nextTick();assert.equal(c.state.value.disabled,true);assert.equal(c.state.value.label,'有未保存设置');await c.toggle(false);assert.equal(posts.length,0);
 });
});

test('real SFC late old-device read cannot overwrite newly selected device',async()=>{
 const gate=deferred();await withBoard(async({m,c,snapshots,until})=>{
  assert.equal(c.loading.value,true);const b=snapshots.get('B');b.settings.logging.maxEntries=2222;b.processes[0].settings.logging.maxEntries=2222;
  m.store.selectedDeviceKey='B';await m.nextTick();await until(()=>!c.loading.value&&c.snapshot.value?.settings.logging.maxEntries===2222);
  gate.resolve(fixture());await new Promise(setImmediate);await m.nextTick();assert.equal(c.snapshot.value.settings.logging.maxEntries,2222);
 },{read:({device,snapshots})=>device==='A'?gate.promise:clone(snapshots.get(device))});
});

test('real SFC late old-device write does not overwrite or disable a new target',async()=>{
 await withBoard(async({m,c,snapshots,posts,until,setWrite})=>{
  await until(()=>!c.loading.value);const gate=deferred(),began=deferred();setWrite(async({device,body,snapshots})=>{began.resolve();await gate.promise;return update(snapshots.get(device),body.settings,'saved-old');});
  const changing=c.toggle(false);await began.promise;m.store.selectedDeviceKey='B';await m.nextTick();await until(()=>!c.loading.value&&c.snapshot.value?.revision==='r1');
  gate.resolve();await changing;assert.equal(posts.length,1);assert.equal(posts[0].device,'A');assert.equal(c.state.value.checked,true);assert.equal(c.snapshot.value.revision,'r1');assert.equal(c.busy.value,false);
 });
});

test('real SFC pending/failed reads are disabled and never render a normal stopped state',async()=>{
 await withBoard(async({c,until,setRead})=>{
  await until(()=>!c.loading.value);setRead(()=>{throw new Error('fixture read failure');});await c.load();assert.equal(c.state.value.label,'读取失败');assert.equal(c.state.value.checked,true);assert.equal(c.state.value.disabled,true);
  setRead(()=>({...fixture(),status:'pending'}));await c.load();assert.equal(c.state.value.label,'等待引擎确认');assert.equal(c.state.value.disabled,true);
 });
});

for(const phase of ['during-write','after-write'])test('confirmed SFC remains operable during background read; stale result ignored '+phase,async()=>{
 await withBoard(async({c,snapshots,posts,until,setRead,setWrite})=>{
  await until(()=>!c.loading.value);const stale=clone(snapshots.get('A')),background=deferred(),writing=deferred(),began=deferred();
  stale.revision='obsolete-background';stale.processes[0].appliedRevision='obsolete-background';let count=0;
  setRead(({device,snapshots})=>++count===1?background.promise:clone(snapshots.get(device)));
  setWrite(async({device,body,snapshots})=>{began.resolve();await writing.promise;return update(snapshots.get(device),body.settings,'saved-from-click');});
  const reading=c.load();let toggle;
  try{
   assert.equal(c.loading.value,true);assert.equal(c.state.value.label,'已启用');assert.equal(c.state.value.disabled,false);
   toggle=c.toggle(false);await began.promise;assert.equal(posts.length,1);assert.equal(c.busy.value,true);
   if(phase==='during-write'){background.resolve(stale);await reading;assert.equal(c.snapshot.value.revision,'r1');}
   writing.resolve();await toggle;assert.equal(c.snapshot.value.revision,'saved-from-click');assert.equal(c.state.value.label,'已暂停');
   if(phase==='after-write'){background.resolve(stale);await reading;assert.equal(c.snapshot.value.revision,'saved-from-click');assert.equal(c.state.value.label,'已暂停');}
   assert.equal(posts.length,1);assert.equal(c.busy.value,false);
  }finally{background.resolve(stale);writing.resolve();await reading;await toggle;}
 });
});

test('switch and wrapper expose explicit disabled and busy accessibility states',async()=>{
 const source=await readFile(filename,'utf8');assert.equal((source.match(/:aria-disabled="busy \|\| state.disabled"/g)||[]).length,2);
 assert.equal((source.match(/:aria-busy="busy \|\| initialLoading"/g)||[]).length,2);
 assert.ok(source.includes(':loading="busy || initialLoading"'));
});

test.after(()=>rm(temporary,{recursive:true,force:true}));
