// Real SymbolsPanel setup/store/API; render is null for host tests, not a substitute for browser UI QA.
import {mkdtemp,readFile,rm} from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {fileURLToPath,pathToFileURL} from 'node:url';
import {parse,compileScript} from '@vue/compiler-sfc';import * as esbuild from 'esbuild-wasm';
const panel=path.dirname(fileURLToPath(import.meta.url));
export const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
export const fixtureImages=[{idx:1,name:'Demo',main:true,imports:2},{idx:7,name:'Fixture.framework',main:false,imports:1}];
export function symbolReply(idx,query='') {const names=(idx===7?['_SSL_write']:['_CCCrypt','_SSL_read']).filter(name=>name.includes(query));return {idx,name:idx===7?'Fixture.framework':'Demo',total:names.length,shown:names.length,symbols:names};}
export const fixtureFetch=async path=>{const url=new URL(path,'http://fixture');return Response.json(url.pathname.endsWith('/symbols/images')?{images:fixtureImages}:symbolReply(Number(url.searchParams.get('img')),url.searchParams.get('q')||''));};
export async function withSymbols(action,options={}) {
  const temporary=await mkdtemp(path.join(os.tmpdir(),'idh-symbols-')),output=path.join(temporary,'symbols.mjs'),filename=path.join(panel,'src/components/SymbolsPanel.vue');
  const {descriptor}=parse(await readFile(filename,'utf8'),{filename});const code=compileScript(descriptor,{id:'symbols-behavior'}).content;
  await esbuild.build({stdin:{contents:code+"\nimport {createRenderer,nextTick} from 'vue';export {store,createRenderer,nextTick};",sourcefile:filename+'.ts',resolveDir:path.dirname(filename),loader:'ts'},outfile:output,bundle:true,platform:'node',format:'esm',alias:{vue:path.join(panel,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},logLevel:'silent'});
  const keys=['document','location','localStorage','fetch'],saved=Object.fromEntries(keys.map(key=>[key,globalThis[key]]));let app,c;
  globalThis.document={querySelector:()=>null,createElement:()=>({})};globalThis.location={origin:'http://fixture',hash:''};globalThis.localStorage={getItem:()=>null,setItem(){}};globalThis.fetch=options.fetch||fixtureFetch;
  try {const m=await import(pathToFileURL(output));const setup=m.default.setup;m.default.setup=(props,context)=>{c=setup(props,context);return ()=>null;};
    m.store.selectedDeviceKey=options.noTarget?'':'device-a';m.store.chosenPkg=options.noTarget?'':'com.fixture';m.store.devices=[{key:'device-a',id:'device-a',address:'device-a',label:'FixtureA',online:true,selected:true},{key:'device-b',id:'device-b',address:'device-b',label:'FixtureB',online:true,selected:false}];
    const renderer=m.createRenderer({createComment:()=>({}),insert(){},remove(){},parentNode:()=>null,nextSibling:()=>null,createElement:()=>({}),createText:()=>({}),setText(){},setElementText(){},patchProp(){}});
    app=renderer.createApp(m.default);app.mount({});
    const settle=async()=>{for(let i=0;i<8;i++){await new Promise(resolve=>setImmediate(resolve));await m.nextTick();}};
    await settle();await action({m,c,settle,unmount:()=>{app.unmount();app=null;}});
  }finally{app?.unmount();for(const key of keys){if(saved[key]===undefined)delete globalThis[key];else globalThis[key]=saved[key];}await rm(temporary,{recursive:true,force:true});}
}
