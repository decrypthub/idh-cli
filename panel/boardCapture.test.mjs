import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild-wasm';
import { clone, GROUPS, fixture, update, deferred } from './boardCaptureFixture.mjs';

const panel = path.dirname(fileURLToPath(import.meta.url)), temporary = await mkdtemp(path.join(os.tmpdir(), 'idh-board-model-'));
const output = path.join(temporary, 'model.mjs');
await esbuild.build({ entryPoints: [path.join(panel, 'src/boardCapture.ts')], outfile: output,
  bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const B = await import(pathToFileURL(output));
const target=(deviceId='A',board='crypto')=>({deviceId,bundleId:'com.fixture',board});
const state=(value, pause,context={})=>B.boardCaptureState(value,'crypto',pause,{deviceId:'A',...context});

test('board mappings cover the exact native catalogue without Android family masks',()=>{
 assert.deepEqual([...new Set(Object.values(B.BOARD_GROUPS).flat())].sort(),[...GROUPS].sort());
 assert.deepEqual(B.BOARD_GROUPS.net,['NETWORK']);assert.deepEqual(B.BOARD_GROUPS.keychain,['KEYCHAIN']);
 assert.ok(B.BOARD_GROUPS.crypto.includes('EVP'));assert.ok(B.BOARD_GROUPS.system.includes('ENV_PROBE'));
});

test('confirmed actual policy and readiness enable; empty leaves never claim capture',()=>{
 const v=fixture();assert.equal(state(v).checked,true);assert.equal(state(v).disabled,false);
 for(const id of B.BOARD_GROUPS.crypto)for(const key of Object.keys(v.settings.capture.groups[id].leaves))v.settings.capture.groups[id].leaves[key]=false;
 const empty=update(v,v.settings);assert.equal(state(empty).checked,false);assert.equal(state(empty).disabled,true);assert.equal(state(empty).label,'未选择采集');
});

test('offline, pending, invalid process set, old revision and mismatched actual settings are disabled, not stopped',()=>{
 for(const change of [v=>{v.status='offline';v.processGenerations=[];v.processes=[]},v=>v.status='pending',v=>v.processes[0].applied=false,v=>v.processes[0].appliedRevision='old',v=>v.processes[0].settings.capture.groups.DIGEST.enabled=false,v=>v.processes[0].pid=0,v=>v.processGenerations.push('missing')]){
  const v=fixture();change(v);const s=state(v);assert.equal(s.disabled,true);assert.notEqual(s.label,'已暂停');assert.notEqual(s.label,'已启用');
 }
});

test('loading, failure and disconnect retain last confirmed switch value while explicitly disabled',()=>{
 for(const context of [{loading:true},{error:'read failed'},{offline:true},{dirty:true},{editing:true}]){
  const s=state(fixture(),undefined,context);assert.equal(s.checked,true);assert.equal(s.disabled,true);
 }
 assert.equal(state(fixture(),undefined,{error:'read failed'}).label,'读取失败');
});

test('readiness false is partial; missing receipts are unknown; disabled groups do not inflate readiness',()=>{
 const v=fixture();v.processes[0].bindings.DIGEST_a=false;assert.equal(state(v).partial,true);assert.equal(state(v).checked,true);
 delete v.processes[0].bindings.HMAC_a;assert.equal(state(v).disabled,false);
 delete v.processes[0].bindings.DIGEST_a;assert.equal(state(v).disabled,true);assert.equal(state(v).label,'入口未确认');
 for(const p of v.processes)for(const method of Object.keys(p.bindings))p.bindings[method]=false;
 v.processes[0].bindings.DIGEST_a=false;assert.equal(state(v).label,'入口未就绪');
});

test('pause and resume preserve every leaf and original parent selection, plus unrelated complete settings',async()=>{
 let current=fixture();const before=clone(current),writes=[];
 const deps={read:async()=>clone(current),write:async(...args)=>{writes.push(clone(args));current=update(current,args[3],writes.length===1?'r2':'r3');return clone(current);}};
 const paused=await B.setBoardCapture(target(),before,false,undefined,deps);
 for(const id of B.BOARD_GROUPS.crypto){assert.equal(current.settings.capture.groups[id].enabled,false);assert.deepEqual(current.settings.capture.groups[id].leaves,before.settings.capture.groups[id].leaves);}
 assert.equal(state(current,paused.pause).label,'已暂停');assert.equal(state(current,paused.pause).disabled,false);
 const resumed=await B.setBoardCapture(target(),paused.snapshot,true,paused.pause,deps);
 assert.deepEqual(resumed.snapshot.settings,before.settings);assert.equal(resumed.pause,undefined);
 assert.deepEqual(writes[0].slice(0,3),['com.fixture','A','r1']);assert.deepEqual(writes[0][4],['g1']);
});

test('resume invalidates on revision, generation, full document, catalogue or target changes',async()=>{
 const base=fixture();const stopped=update(base,B.planBoardCapture(base,'crypto',false,undefined,'A'));
 const pause=(await B.setBoardCapture(target(),base,false,undefined,{read:async()=>base,write:async()=>stopped})).pause;
 for(const change of [v=>v.revision='different',v=>v.processGenerations=['different'],v=>v.settings.logging.maxEntries++,v=>v.catalogue[0].methods.push('new')]){
  const changed=clone(stopped);change(changed);assert.equal(B.pausedBoardMatches(pause,changed,'crypto','A'),false);
 }
 assert.equal(B.pausedBoardMatches(pause,stopped,'crypto','B'),false);
 let writes=0;await assert.rejects(B.setBoardCapture(target('B'),stopped,true,pause,{read:async()=>stopped,write:async()=>{writes++;return base;}}));assert.equal(writes,0);
});

test('fresh CAS/process-set/document checks reject a stale click without writing',async()=>{
 for(const change of [v=>v.revision='r2',v=>v.processGenerations.push('g2'),v=>v.settings.logging.maxEntries++]){
  const old=fixture(),fresh=fixture();change(fresh);let writes=0;
  await assert.rejects(B.setBoardCapture(target(),old,false,undefined,{read:async()=>fresh,write:async()=>{writes++;return fresh;}}),/配置或运行进程/);assert.equal(writes,0);
 }
});

test('drafts block both before read and after an in-flight read; no browser draft is discarded',async()=>{
 let dirty=true,reads=0,writes=0;const v=fixture(),gate=deferred();
 const deps={hasDraft:()=>dirty,read:async()=>{reads++;return gate.promise;},write:async()=>{writes++;return v;}};
 await assert.rejects(B.setBoardCapture(target(),v,false,undefined,deps),/未保存设置/);assert.equal(reads,0);
 dirty=false;const request=B.setBoardCapture(target(),v,false,undefined,deps);dirty=true;gate.resolve(v);
 await assert.rejects(request,/未保存设置/);assert.equal(writes,0);
});

test('target switch during read prevents writing; target switch after write never returns a new-target receipt',async()=>{
 const v=fixture(),read=deferred();let current=true,writes=0;
 const first=B.setBoardCapture(target(),v,false,undefined,{current:()=>current,read:()=>read.promise,write:async()=>{writes++;return v;}});
 current=false;read.resolve(v);await assert.rejects(first,/已切换/);assert.equal(writes,0);
 current=true;const write=deferred(),started=deferred();
 const second=B.setBoardCapture(target(),v,false,undefined,{current:()=>current,read:async()=>v,write:()=>{started.resolve();return write.promise;}});
 await started.promise;current=false;write.resolve(update(v,B.planBoardCapture(v,'crypto',false,undefined,'A')));await assert.rejects(second,/已切换/);
});

test('unknown saves are not retried; persisted-but-pending acknowledgement remains disabled',async()=>{
 const v=fixture();let writes=0;
 await assert.rejects(B.setBoardCapture(target(),v,false,undefined,{read:async()=>v,write:async()=>{writes++;throw new Error('unknown transport');}}),/unknown transport/);assert.equal(writes,1);
 const pending=await B.setBoardCapture(target(),v,false,undefined,{read:async()=>v,write:async(_b,_d,_r,settings)=>({...update(v,settings),status:'pending'})});
 assert.equal(state(pending.snapshot,pending.pause).disabled,true);assert.equal(state(pending.snapshot,pending.pause).label,'等待引擎确认');
});

test('window-lifetime pause memory is target-isolated and defensively copied',async()=>{
 const v=fixture(),saved=await B.setBoardCapture(target(),v,false,undefined,{read:async()=>v,write:async(_b,_d,_r,settings)=>update(v,settings)});
 B.rememberBoardPause(target(),saved.pause);assert.equal(B.readBoardPause(target('B')),undefined);
 const copy=B.readBoardPause(target());copy.parents.DIGEST=false;copy.settings.logging.maxEntries=1;
 assert.equal(B.readBoardPause(target()).parents.DIGEST,true);assert.equal(B.readBoardPause(target()).settings.logging.maxEntries,2000);
 B.rememberBoardPause(target());assert.equal(B.readBoardPause(target()),undefined);
});

test.after(()=>rm(temporary,{recursive:true,force:true}));
