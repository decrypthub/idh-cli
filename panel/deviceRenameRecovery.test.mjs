import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import * as esbuild from 'esbuild-wasm';
const panel=path.dirname(fileURLToPath(import.meta.url)),sourcePanel=process.env.IDH_DEVICE_TEST_SOURCE||panel;
const temporary=await mkdtemp(path.join(os.tmpdir(),'idh-rename-recovery-')),output=path.join(temporary,'store.mjs');
const built=await esbuild.build({entryPoints:[path.join(sourcePanel,'src/store.ts')],bundle:true,write:false,format:'esm',platform:'node',alias:{vue:path.join(panel,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},logLevel:'silent'});
await writeFile(output,built.outputFiles[0].contents);let instance=0;
const device=(id='a',name='old')=>({id,address:'http://192.0.2.1:8088',kind:'device',online:true,selected:true,connectionName:name,displayName:name||'192.0.2.1:8088'});
const reply=(name='new',id='a')=>({devices:[device(id,name)],usb:[],selected:id});
async function fixture(action){const before={storage:globalThis.localStorage,fetch:globalThis.fetch};const values=new Map();globalThis.localStorage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)};try{const m=await import(pathToFileURL(output).href+'?case='+(++instance));m.store.selectedDeviceKey='a';m.store.devices=[{key:'a',id:'a',address:'http://192.0.2.1:8088',label:'old',online:true,selected:true,connectionName:'old'}];await action(m);}finally{globalThis.fetch=before.fetch;if(before.storage===undefined)delete globalThis.localStorage;else globalThis.localStorage=before.storage;}}
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return{promise,resolve,reject}};

test('lost rename reply but persisted target/name is confirmed by exactly one read, never a second write',async()=>fixture(async m=>{
 const calls=[];globalThis.fetch=async(path,init)=>{calls.push({path,method:init?.method||'GET',body:init?.body});if(init?.method==='POST')throw new TypeError('Failed to fetch');return Response.json(reply('new'));};
 await m.renameDeviceById('a',' new ');assert.equal(m.store.devices[0].connectionName,'new');assert.deepEqual(calls.map(c=>c.method),['POST','GET']);assert.equal(JSON.parse(calls[0].body).id,'a');
}));
test('lost reply with old/missing/wrong-target name stays unconfirmed and does not overwrite current rows',async()=>{
 for(const result of [reply('old'),reply('new','other'),{devices:[{...device(),connectionName:undefined}]},{devices:[]},null,{devices:[null]},{devices:[device('a','new'),null]},{devices:[device('a','new'),device('a','new')]}])await fixture(async m=>{
  let writes=0,reads=0;globalThis.fetch=async(_path,init)=>{if(init?.method==='POST'){writes++;throw new TypeError('Failed to fetch')}reads++;return Response.json(result);};
  await assert.rejects(m.renameDeviceById('a','new'),/connection_rename_unconfirmed/);assert.equal(writes,1);assert.equal(reads,1);assert.equal(m.store.devices[0].connectionName,'old');
 });
});
test('read-back network failure reports unconfirmed, preserving last-known data',async()=>fixture(async m=>{
 let writes=0,reads=0;globalThis.fetch=async(_path,init)=>{if(init?.method==='POST')writes++;else reads++;throw new TypeError('Failed to fetch')};
 await assert.rejects(m.renameDeviceById('a','new'),/connection_rename_unconfirmed/);assert.equal(writes,1);assert.equal(reads,1);assert.equal(m.store.devices[0].connectionName,'old');assert.equal(m.store.devicesFailed,true);
}));
test('explicit validation/storage rejection is not hidden by read-back or repeated writes',async()=>{
 for(const [status,error] of [[400,'invalid_connection_label'],[500,'connection_save_failed']])await fixture(async m=>{
  const methods=[];globalThis.fetch=async(_path,init)=>{methods.push(init?.method||'GET');return Response.json({error},{status})};
  await assert.rejects(m.renameDeviceById('a','new'),new RegExp(error));assert.deepEqual(methods,['POST']);assert.equal(m.store.devices[0].connectionName,'old');
 });
});
test('invalid local names reject without sending a write or reading an old equal value',async()=>{
 for(const name of ['bad\nname','x'.repeat(65),'bad\u200bname'])await fixture(async m=>{let calls=0;globalThis.fetch=async()=>{calls++;return Response.json(reply('new'))};await assert.rejects(m.renameDeviceById('a',name),/invalid_connection_label/);assert.equal(calls,0);});
});
test('successful 200 without the exact named target is not treated as persistence confirmation',async()=>fixture(async m=>{
 let calls=0;globalThis.fetch=async()=>{calls++;return Response.json(reply('new','wrong'))};await assert.rejects(m.renameDeviceById('a','new'),/connection_rename_unconfirmed/);assert.equal(calls,1);assert.equal(m.store.devices[0].connectionName,'old');
}));
test('target switch while a write or read-back is pending cannot apply old rows or report confirmed',async()=>{
 for(const phase of ['write','read'])await fixture(async m=>{
  const wait=deferred();let entered;const reached=new Promise(r=>{entered=r});let posts=0;
  globalThis.fetch=async(_path,init)=>{if(init?.method==='POST'){posts++;if(phase==='write'){entered();return wait.promise}throw new TypeError('Failed to fetch')}entered();return wait.promise;};
  const pending=m.renameDeviceById('a','new');await reached;m.store.selectedDeviceKey='b';m.store.devices=[{key:'b',id:'b',address:'http://192.0.2.2:8088',label:'B',connectionName:'B',online:true,selected:true}];wait.resolve(Response.json(reply('new')));
  await assert.rejects(pending,/connection_rename_unconfirmed/);assert.equal(posts,1);assert.equal(m.store.selectedDeviceKey,'b');assert.equal(m.store.devices[0].id,'b');
 });
});
test('A-B-A selection epoch rejects a late rename receipt even when the key returns to A',async()=>fixture(async m=>{
 const wait=deferred();let renamed=false;
 globalThis.fetch=async(path,init)=>{if(path==='/api/devices'&&init?.method==='POST'){const body=JSON.parse(init.body);if(body.action==='rename'){renamed=true;return wait.promise}return Response.json(reply('old',body.id))}if(path==='/health')return Response.json({ok:true,service:'idhjd',apps:[]});return Response.json({ok:true,apps:[],scope:[],recorded:[]});};
 const pending=m.renameDeviceById('a','new');assert.equal(renamed,true);await m.chooseDevice('b');await m.chooseDevice('a');wait.resolve(Response.json(reply('new')));await assert.rejects(pending,/connection_rename_unconfirmed/);
}));
test('a newer explicit rename cannot be undone by an older delayed receipt',async()=>fixture(async m=>{
 const wait=deferred();let posts=0;
 globalThis.fetch=async(_path,init)=>{const body=JSON.parse(init.body);posts++;return body.name==='first'?wait.promise:Response.json(reply('second'));};
 const old=m.renameDeviceById('a','first');await m.renameDeviceById('a','second');wait.resolve(Response.json(reply('first')));await assert.rejects(old,/connection_rename_unconfirmed/);assert.equal(m.store.devices[0].connectionName,'second');assert.equal(posts,2);
}));
test('rename keeps the existing bounded 30s API budget for write and verification read',async()=>fixture(async m=>{
 const real=globalThis.setTimeout,delays=[];globalThis.setTimeout=(fn,ms,...args)=>{delays.push(ms);return real(fn,ms,...args)};
 try{globalThis.fetch=async(_path,init)=>{if(init?.method==='POST')throw new TypeError('Failed to fetch');return Response.json(reply('new'))};await m.renameDeviceById('a','new');assert.deepEqual(delays.filter(ms=>ms>=30000),[30000,30000]);}finally{globalThis.setTimeout=real;}
}));
test.after(async()=>{await rm(temporary,{recursive:true,force:true});});
