import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild-wasm';
import { clone, fixture, update } from './boardCaptureFixture.mjs';

const panel=path.dirname(fileURLToPath(import.meta.url)),temporary=await mkdtemp(path.join(os.tmpdir(),'idh-board-session-'));
const output=path.join(temporary,'model.mjs'),source=path.join(panel,'src/boardCapture.ts');
await esbuild.build({stdin:{contents:await readFile(process.env.IDH_BOARD_SESSION_SOURCE||source,'utf8'),sourcefile:source,resolveDir:path.dirname(source),loader:'ts'},outfile:output,bundle:true,format:'esm',platform:'node',logLevel:'silent'});
const KEY='idh.board-pauses.v1',target=(deviceId='A',bundleId='com.fixture',board='crypto')=>({deviceId,bundleId,board});
let modules=0;
const fresh=()=>import(pathToFileURL(output)+'?instance='+(++modules));
function storage(initial={}){
 const data=new Map(Object.entries(initial));return {data,getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,String(value)),removeItem:key=>data.delete(key)};
}
async function session(action){
 const names=['sessionStorage','performance','fetch'],old=Object.fromEntries(names.map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]));
 let navigation='navigate',writes=0;const disk=storage();
 Object.defineProperty(globalThis,'sessionStorage',{configurable:true,writable:true,value:disk});
 Object.defineProperty(globalThis,'performance',{configurable:true,writable:true,value:{getEntriesByType:()=>[{type:navigation}],now:()=>Date.now()}});
 Object.defineProperty(globalThis,'fetch',{configurable:true,writable:true,value:async()=>{writes++;throw new Error('Automatic phone I/O is forbidden in session restoration');}});
 try{await action({disk,setNavigation:value=>navigation=value,setStorage:value=>globalThis.sessionStorage=value,writes:()=>writes});}
 finally{for(const name of names){if(old[name])Object.defineProperty(globalThis,name,old[name]);else delete globalThis[name];}}
}
async function paused(module){
 const before=fixture(),result=await module.setBoardCapture(target(),before,false,undefined,{read:async()=>clone(before),write:async(_b,_d,_r,settings)=>update(before,settings,'paused-r2')});
 return {before,...result};
}

test('a fresh module on actual same-window reload restores exact paused selection and performs zero phone I/O',()=>session(async({disk,setNavigation,writes})=>{
 const first=await fresh(),saved=await paused(first);first.rememberBoardPause(target(),saved.pause);
 const raw=disk.getItem(KEY);assert.ok(raw);assert.equal(JSON.parse(raw).version,1);
 setNavigation('reload');const reloaded=await fresh(),memo=reloaded.readBoardPause(target(),saved.snapshot);
 assert.ok(memo);assert.equal(memo.persistence,'session');assert.equal(reloaded.boardCaptureState(saved.snapshot,'crypto',memo,{deviceId:'A'}).disabled,false);
 assert.deepEqual(reloaded.planBoardCapture(saved.snapshot,'crypto',true,memo,'A'),saved.before.settings);
 assert.equal(writes(),0);
}));

test('session pause never crosses device, App or board; changed generation, revision, document and catalogue are cleaned',()=>session(async({disk,setNavigation,setStorage,writes})=>{
 const first=await fresh(),saved=await paused(first);first.rememberBoardPause(target(),saved.pause);const raw=disk.getItem(KEY);
 setNavigation('reload');let module=await fresh();
 assert.equal(module.readBoardPause(target('B')),undefined);assert.equal(module.readBoardPause(target('A','com.other')),undefined);assert.equal(module.readBoardPause(target('A','com.fixture','net')),undefined);
 for(const change of [value=>value.processGenerations=['new-g'],value=>value.revision='new-r',value=>value.settings.logging.maxEntries++,value=>value.catalogue[0].methods.push('new-entry')]){
  const isolated=storage({[KEY]:raw});setStorage(isolated);module=await fresh();const current=clone(saved.snapshot);change(current);
  assert.equal(module.readBoardPause(target(),current),undefined);assert.equal(isolated.getItem(KEY),null);
 }
 assert.equal(writes(),0);
}));

test('corrupt, wrong-version, oversized or fake-parent session documents are rejected without phone I/O',()=>session(async({disk,setNavigation,setStorage,writes})=>{
 const first=await fresh(),saved=await paused(first);first.rememberBoardPause(target(),saved.pause);const document=JSON.parse(disk.getItem(KEY));
 const mutations=[value=>value.version=2,value=>value.extra=true,value=>value.entries[0].parents.DIGEST=1,value=>delete value.entries[0].parents.DIGEST,
  value=>value.entries[0].parents.foreign=true,value=>Object.keys(value.entries[0].parents).forEach(key=>value.entries[0].parents[key]=false),
  value=>value.entries[0].settings.capture.groups.DIGEST.enabled=true,value=>value.entries[0].catalogue='[]',value=>value.entries[0].processGenerations=['g1','g1'],value=>value.entries=Array.from({length:17},()=>value.entries[0])];
 const bad=['{','x'.repeat(256*1024+1),...mutations.map(mutate=>{const value=clone(document);mutate(value);return JSON.stringify(value);})];
 setNavigation('reload');for(const raw of bad){const isolated=storage({[KEY]:raw});setStorage(isolated);const module=await fresh();assert.equal(module.readBoardPause(target()),undefined);assert.equal(isolated.getItem(KEY),null);}
 assert.equal(writes(),0);
}));

test('denied reads or quota writes keep memory only, expose the explicit refresh warning and never write to a phone',()=>session(async({setNavigation,setStorage,writes})=>{
 for(const mode of ['read-denied','write-denied','write-silent','navigation-unknown']){
  const disk=storage();if(mode==='read-denied')disk.getItem=()=>{throw new Error('denied');};else disk.setItem=()=>{throw new Error('quota');};
  if(mode==='write-silent')disk.setItem=()=>{};
  setStorage(disk);setNavigation(mode==='navigation-unknown'?undefined:mode==='read-denied'?'reload':'navigate');const module=await fresh(),saved=await paused(module);module.rememberBoardPause(target(),saved.pause);
  const memo=module.readBoardPause(target(),saved.snapshot);assert.ok(memo);assert.equal(memo.persistence,'memory');
  assert.match(module.boardCaptureState(saved.snapshot,'crypto',memo,{deviceId:'A'}).hint,/仅本次页面可恢复，刷新后请在设置核对/);
  setNavigation('reload');const reloaded=await fresh();assert.equal(reloaded.readBoardPause(target()),undefined);
 }
 assert.equal(writes(),0);
}));

test('bounded session storage evicts oldest scopes, keeps at most16 and stays below256KiB',()=>session(async({disk,writes})=>{
 const module=await fresh(),saved=await paused(module);
 for(let i=0;i<20;i++)module.rememberBoardPause(target('device-'+i),{...saved.pause,deviceId:'device-'+i});
 const raw=disk.getItem(KEY);assert.ok(new TextEncoder().encode(raw).length<=256*1024);assert.ok(JSON.parse(raw).entries.length<=16);
 assert.equal(module.readBoardPause(target('device-0')),undefined);assert.ok(module.readBoardPause(target('device-19')));assert.equal(writes(),0);
}));

test('a newly navigated window rejects an inherited opener session copy without touching other keys or phones',()=>session(async({disk,setNavigation,setStorage,writes})=>{
 const first=await fresh(),saved=await paused(first);first.rememberBoardPause(target(),saved.pause);const copied=storage({[KEY]:disk.getItem(KEY),unrelated:'preserve'});
 setStorage(copied);setNavigation('navigate');const secondWindow=await fresh();assert.equal(secondWindow.readBoardPause(target()),undefined);
 assert.equal(copied.getItem(KEY),null);assert.equal(copied.getItem('unrelated'),'preserve');assert.ok(disk.getItem(KEY));assert.equal(writes(),0);
}));

test.after(()=>rm(temporary,{recursive:true,force:true}));
