// Actual DumpPanel setup/store/API. Host renderer is null: not physical-device or visual QA.
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';import os from 'node:os';import {fileURLToPath,pathToFileURL} from 'node:url';
import {parse,compileScript} from '@vue/compiler-sfc';import * as esbuild from 'esbuild-wasm';
const panel=path.dirname(fileURLToPath(import.meta.url));
export const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
export const fixtureGeneration=device=>device==='device-b'?'generation-b':'generation-a';
export const fixturePid=device=>device==='device-b'?202:101;
export function dumpReply(body,device='device-a',init={}) {return Response.json(body,{...init,headers:{'X-IDH-Process-Generation':fixtureGeneration(device),'X-IDH-Process-Pid':String(fixturePid(device)),...init.headers}});}
export async function fixtureFetch(url,init={}) {
  const u=new URL(url,'http://fixture'),device=new Headers(init.headers).get('X-IDH-Device')||'device-a';
  if(u.pathname==='/health')return Response.json({ok:true,apps:[{bundleId:'com.fixture',pid:fixturePid(device),processGeneration:fixtureGeneration(device)}]});
  if(u.pathname.endsWith('/dump/status'))return dumpReply({state:'done',progress:100,binReady:true,ipaReady:true,binName:device+'.bin',ipaName:device+'.zip'},device);
  if(u.pathname.endsWith('/dump/images'))return dumpReply({images:[{name:device+'.dylib',size:1024,encrypted:true}]},device);
  if(u.pathname.endsWith('/dump'))return dumpReply({started:true},device);
  throw Error('Unexpected fixture request '+url);
}
export async function withDump(action,options={}) {
  options={sourceRoot:process.env.IDH_DUMP_SOURCE_ROOT,...options};
  const temporary=await mkdtemp(path.join(os.tmpdir(),'idh-dump-')),output=path.join(temporary,'dump.mjs');
  const filename=path.join(options.sourceRoot||path.dirname(panel),'panel/src/components/DumpPanel.vue');
  const {descriptor}=parse(await readFile(filename,'utf8'),{filename});const code=compileScript(descriptor,{id:'dump-behavior'}).content;
  await esbuild.build({stdin:{contents:code+"\nimport {createRenderer,nextTick} from 'vue';export {store,createRenderer,nextTick};export {setDeviceContext} from '../api';export {toasts} from '../store';",sourcefile:filename+'.ts',resolveDir:path.dirname(filename),loader:'ts'},outfile:output,bundle:true,platform:'node',format:'esm',alias:{vue:path.join(panel,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},logLevel:'silent'});
  const keys=['document','location','localStorage','fetch','window','setTimeout'],saved=Object.fromEntries(keys.map(key=>[key,globalThis[key]]));
  const downloads=[],downloadNames=[],timeouts=new Map(),intervals=new Map();let timer=0,app,c;
  globalThis.document={querySelector:()=>null,body:{appendChild(){}},createElement:()=>({href:'',click(){downloads.push(this.href);downloadNames.push(this.download||'');},remove(){}})};
  globalThis.location={origin:'http://fixture',hash:''};globalThis.localStorage={getItem:()=>null,setItem(){}};globalThis.fetch=options.fetch||fixtureFetch;
  globalThis.setTimeout=(...args)=>{const handle=saved.setTimeout(...args);handle.unref?.();return handle;};
  globalThis.window={addEventListener(){},removeEventListener(){},setInterval:fn=>{intervals.set(++timer,fn);return timer;},clearInterval:id=>intervals.delete(id),setTimeout:fn=>{timeouts.set(++timer,fn);return timer;},clearTimeout:id=>timeouts.delete(id)};
  try {
    const m=await import(pathToFileURL(output));const setup=m.default.setup;m.default.setup=(props,context)=>{c=setup(props,context);return ()=>null;};
    m.store.selectedDeviceKey=options.noTarget?'':'device-a';m.store.chosenPkg=options.noTarget?'':'com.fixture';m.store.deviceSelecting=!!options.selecting;
    m.store.devices=[{key:'device-a',id:'device-a',address:'device-a',label:'Fixture A',preferenceKey:'physical-a',online:true,selected:true},{key:'device-b',id:'device-b',address:'device-b',label:'Fixture B',preferenceKey:'physical-b',online:true,selected:false}];m.setDeviceContext('device-a');
    const renderer=m.createRenderer({createComment:()=>({}),insert(){},remove(){},parentNode:()=>null,nextSibling:()=>null,createElement:()=>({}),createText:()=>({}),setText(){},setElementText(){},patchProp(){}});
    app=renderer.createApp(m.default);app.mount({});
    const settle=async()=>{for(let i=0;i<8;i++){await new Promise(resolve=>setImmediate(resolve));await m.nextTick();}};
    await settle();await action({m,c,settle,downloads,downloadNames,timeouts,intervals,runTimeouts:async()=>{const pending=[...timeouts.values()];timeouts.clear();for(const fn of pending)fn();await settle();},unmount:()=>{app.unmount();app=null;}});
  } finally {app?.unmount();for(const key of keys){if(saved[key]===undefined)delete globalThis[key];else globalThis[key]=saved[key];}await rm(temporary,{recursive:true,force:true});}
}
