// Actual FilesPanel setup + unchanged production App.vue main subtree + actual chooseDevice.
// One bundled Vue runtime; null child render is host behavior QA, not visual/physical-device QA.
import {mkdtemp,readFile,rm} from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';import {parse,compileScript,compileTemplate} from '@vue/compiler-sfc';import * as esbuild from 'esbuild-wasm';
const panel=path.dirname(fileURLToPath(import.meta.url));
export const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
export const deviceOf=init=>new Headers(init?.headers).get('X-IDH-Device')||'';
export const fixtureEntries=device=>[{name:device==='device-a'?'A-only-secret.txt':'B-only.txt',type:'file',size:20,mtime:1700000000},{name:'Documents',type:'dir'}];
export const fixtureSource=(device,bundle='com.fixture')=>({pid:bundle==='com.other'?303:device==='device-b'?202:101,processGeneration:bundle==='com.other'?'generation-other':device==='device-b'?'generation-b':'generation-a'});
export function fileReply(body,device='device-a',bundle='com.fixture',init={}) {const source=fixtureSource(device,bundle);return Response.json(body,{...init,headers:{'X-IDH-Process-Generation':source.processGeneration,'X-IDH-Process-Pid':String(source.pid),...init.headers}});}
export async function fixtureFetch(url,init={}) {
 const u=new URL(url,'http://fixture'),device=deviceOf(init),bundle=u.pathname.includes('/com.other/')?'com.other':'com.fixture';
 if(u.pathname==='/api/devices')return Response.json({devices:[{id:'device-a',address:'a',online:true,selected:false},{id:'device-b',address:'b',online:true,selected:true}]});
 if(u.pathname==='/api/apps')return Response.json({ok:true,apps:[{bundleId:'com.fixture',name:'Fixture',running:true},{bundleId:'com.other',name:'Other',running:true}],scope:['com.fixture','com.other'],recorded:[{bundleId:'com.fixture',running:true}]});
 if(u.pathname==='/health')return Response.json({ok:true,service:'idhjd',apps:['com.fixture','com.other'].map(bundleId=>({bundleId,...fixtureSource(device,bundleId)}))});
 if(u.pathname.endsWith('/events'))return Response.json({ok:true,events:[],hasOlder:false});
 if(u.pathname.endsWith('/files/preview'))return fileReply({ok:true,path:u.searchParams.get('path')||'',text:'CONTENTS_FROM_'+device,format:'text',size:20},device,bundle);
 if(u.pathname.endsWith('/files'))return fileReply({path:u.searchParams.get('path')||'',entries:fixtureEntries(device)},device,bundle);
 throw Error('Unexpected Files fixture '+url);
}
export async function withFiles(action,options={}) {
 options={sourceRoot:process.env.IDH_FILES_SOURCE_ROOT,...options};
 const temporary=await mkdtemp(path.join(os.tmpdir(),'idh-files-')),output=path.join(temporary,'files.mjs');
 const filename=path.join(options.sourceRoot||path.dirname(panel),'panel/src/components/FilesPanel.vue');
 const {descriptor}=parse(await readFile(filename,'utf8'),{filename});const code=compileScript(descriptor,{id:'files-behavior'}).content;
 const appFile=path.join(path.dirname(filename),'../App.vue'),appSource=await readFile(appFile,'utf8');
 const exactMain=appSource.match(/<main class="panel-body">[\s\S]*?<\/main>/)?.[0];
 assert.ok(exactMain?.includes('<FilesPanel v-if="store.view === \'files\'" />'),'use unchanged production parent lifetime, not a key/remount workaround');
 const parentCode=compileTemplate({source:exactMain,id:'files-production-lifetime',filename:appFile}).code;
 await esbuild.build({stdin:{contents:code+'\n'+parentCode+"\nimport {createRenderer,nextTick} from 'vue';import {chooseDevice,choosePackage,toasts} from '../store';import {setDeviceContext} from '../api';export {store,createRenderer,nextTick,chooseDevice,choosePackage,toasts,setDeviceContext};",sourcefile:filename+'.ts',resolveDir:path.dirname(filename),loader:'ts'},outfile:output,bundle:true,platform:'node',format:'esm',nodePaths:[path.join(panel,'node_modules')],mainFields:['module','main'],alias:{vue:path.join(panel,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},logLevel:'silent'});
 const keys=['document','location','localStorage','fetch','window','history','setTimeout'],saved=Object.fromEntries(keys.map(k=>[k,globalThis[k]])),navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 const downloads=[],copied=[],calls=[];let app,c,setupCount=0,unmountCount=0;
 globalThis.document={querySelector:()=>null,body:{appendChild(){}},createElement:()=>({href:'',download:'',click(){downloads.push({href:this.href,name:this.download});},remove(){}})};
 globalThis.location={origin:'http://fixture',hash:'',pathname:'/',search:''};globalThis.localStorage={getItem:()=>null,setItem(){}};
 globalThis.window={addEventListener(){},removeEventListener(){}};
 globalThis.history={replaceState(_a,_b,value){const url=new URL(value,'http://fixture');Object.assign(globalThis.location,{hash:url.hash,pathname:url.pathname,search:url.search});}};
 globalThis.setTimeout=(...args)=>{const handle=saved.setTimeout(...args);handle.unref?.();return handle;};
 Object.defineProperty(globalThis,'navigator',{value:{clipboard:{writeText:async text=>{copied.push(text);}}},configurable:true});
 globalThis.fetch=async(url,init={})=>{const u=new URL(url,'http://fixture');calls.push({url:u,device:deviceOf(init),signal:init.signal,method:init.method||'GET'});return (options.fetch||fixtureFetch)(url,init);};
 try {
  const m=await import(pathToFileURL(output));const setup=m.default.setup;m.default.setup=(props,context)=>{setupCount++;c=setup(props,context);return ()=>null;};m.default.unmounted=()=>unmountCount++;
  m.store.selectedDeviceKey=options.noDevice?'':'device-a';m.setDeviceContext(m.store.selectedDeviceKey);m.store.chosenPkg=options.noTarget?'':'com.fixture';m.store.deviceSelecting=!!options.selecting;m.store.view='files';
  m.store.devices=[{key:'device-a',id:'device-a',address:'a',label:'Fixture A',preferenceKey:'device-a',online:true,selected:true},{key:'device-b',id:'device-b',address:'b',label:'Fixture B',preferenceKey:'device-b',online:true,selected:false}];
  const renderer=m.createRenderer({createComment:()=>({}),insert(){},remove(){},parentNode:()=>null,nextSibling:()=>null,createElement:()=>({}),createText:()=>({}),setText(){},setElementText(){},patchProp(){}});
  const nullComponent={render:()=>null};const Parent={setup:()=>({store:m.store}),components:{FilesPanel:m.default,CapturePanel:nullComponent,SymbolsPanel:nullComponent,DumpPanel:nullComponent},render:m.render};
  app=renderer.createApp(Parent);app.mount({});
  const settle=async()=>{for(let i=0;i<8;i++){await new Promise(resolve=>setImmediate(resolve));await m.nextTick();}};
  await settle();await action({m,c,component:()=>c,settle,downloads,copied,calls,lifecycle:()=>({setupCount,unmountCount}),unmount:()=>{app.unmount();app=null;}});
 } finally {app?.unmount();for(const key of keys){if(saved[key]===undefined)delete globalThis[key];else globalThis[key]=saved[key];}if(navigatorDescriptor)Object.defineProperty(globalThis,'navigator',navigatorDescriptor);else delete globalThis.navigator;await rm(temporary,{recursive:true,force:true});}
}
