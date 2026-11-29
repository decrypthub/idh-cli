// Actual FilesPanel setup + unchanged production App.vue main subtree + actual chooseDevice.
// rendered:true also mounts the actual FilesPanel template with host widget adapters.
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
 const {descriptor}=parse(await readFile(filename,'utf8'),{filename});const script=compileScript(descriptor,{id:'files-behavior'}),code=script.content;
 const fileTemplate=options.rendered?compileTemplate({source:descriptor.template.content,id:'files-behavior',filename,compilerOptions:{bindingMetadata:script.bindings}}):null;
 if(fileTemplate)assert.deepEqual(fileTemplate.errors,[]);
 const appFile=path.join(path.dirname(filename),'../App.vue'),appSource=await readFile(appFile,'utf8');
 const exactMain=appSource.match(/<main class="panel-body">[\s\S]*?<\/main>/)?.[0];
 assert.ok(exactMain?.includes('<FilesPanel v-if="store.view === \'files\'" />'),'use unchanged production parent lifetime, not a key/remount workaround');
 const parentCode=compileTemplate({source:exactMain,id:'files-production-lifetime',filename:appFile}).code;
 await esbuild.build({stdin:{contents:code+'\n'+parentCode+(options.rendered?"\nimport {render as filesRender} from 'files-actual-template';export {filesRender};":"")+"\nimport {createRenderer,nextTick,h} from 'vue';import {chooseDevice,choosePackage,toasts} from '../store';import {setDeviceContext} from '../api';export {store,createRenderer,nextTick,h,chooseDevice,choosePackage,toasts,setDeviceContext};",sourcefile:filename+'.ts',resolveDir:path.dirname(filename),loader:'ts'},outfile:output,bundle:true,platform:'node',format:'esm',nodePaths:[path.join(panel,'node_modules')],mainFields:['module','main'],alias:{vue:path.join(panel,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},plugins:options.rendered?[{name:'files-real-template',setup(build){build.onResolve({filter:/^files-actual-template$/},()=>({path:'template',namespace:'files-render'}));build.onLoad({filter:/.*/,namespace:'files-render'},()=>({contents:fileTemplate.code,loader:'js',resolveDir:path.dirname(filename)}));}}]:[],logLevel:'silent'});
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
  const m=await import(pathToFileURL(output));const setup=m.default.setup;m.default.setup=(props,context)=>{setupCount++;c=setup(props,context);return options.rendered?c:()=>null;};if(options.rendered)m.default.render=m.filesRender;m.default.unmounted=()=>unmountCount++;
  m.store.selectedDeviceKey=options.noDevice?'':'device-a';m.setDeviceContext(m.store.selectedDeviceKey);m.store.chosenPkg=options.noTarget?'':'com.fixture';m.store.deviceSelecting=!!options.selecting;m.store.view='files';
  m.store.devices=[{key:'device-a',id:'device-a',address:'a',label:'Fixture A',preferenceKey:'device-a',online:true,selected:true},{key:'device-b',id:'device-b',address:'b',label:'Fixture B',preferenceKey:'device-b',online:true,selected:false}];
  const node=(type,text='')=>({type,text,props:{},children:[],parent:null});
  const remove=n=>{if(n.parent){const i=n.parent.children.indexOf(n);if(i>=0)n.parent.children.splice(i,1);}n.parent=null;};
  const renderer=m.createRenderer(options.rendered?{createElement:node,createText:text=>node('#text',text),createComment:text=>node('#comment',text),insert(n,p,a){remove(n);const i=a?p.children.indexOf(a):-1;if(i<0)p.children.push(n);else p.children.splice(i,0,n);n.parent=p;},remove,parentNode:n=>n.parent,nextSibling:n=>n.parent?.children[n.parent.children.indexOf(n)+1]||null,setText(n,t){n.text=t;},setElementText(n,t){n.text=t;n.children=[];},patchProp(n,k,_o,v){n.props[k]=v;}}:{createComment:()=>({}),insert(){},remove(){},parentNode:()=>null,nextSibling:()=>null,createElement:()=>({}),createText:()=>({}),setText(){},setElementText(){},patchProp(){}});
  const nullComponent={render:()=>null};const Parent={setup:()=>({store:m.store}),components:{FilesPanel:m.default,CapturePanel:nullComponent,SymbolsPanel:nullComponent,DumpPanel:nullComponent,BinaryWorkspace:nullComponent},render:m.render};
  app=renderer.createApp(Parent);const tree=options.rendered?node('root'):{};
  if(options.rendered){app.component('n-button',{inheritAttrs:false,setup:(_,ctx)=>()=>m.h('button',ctx.attrs,ctx.slots.default?.())});app.component('n-icon',{inheritAttrs:false,setup:()=>()=>null});app.component('n-input',{inheritAttrs:false,props:['value','inputProps'],emits:['update:value'],setup:(p,ctx)=>()=>m.h('input',{...ctx.attrs,...p.inputProps,value:p.value,onInput:event=>ctx.emit('update:value',event.target.value)})});}
  app.mount(tree);
  const settle=async()=>{for(let i=0;i<8;i++){await new Promise(resolve=>setImmediate(resolve));await m.nextTick();}};
  const nodes=()=>{const all=[];const visit=n=>{all.push(n);n.children?.forEach(visit);};visit(tree);return all;};
  const text=n=>n?.type==='#comment'?'':(n?.text||'')+(n?.children||[]).map(text).join('');
  await settle();await action({m,c,component:()=>c,settle,downloads,copied,calls,nodes,text,lifecycle:()=>({setupCount,unmountCount}),unmount:()=>{app.unmount();app=null;}});
 } finally {app?.unmount();for(const key of keys){if(saved[key]===undefined)delete globalThis[key];else globalThis[key]=saved[key];}if(navigatorDescriptor)Object.defineProperty(globalThis,'navigator',navigatorDescriptor);else delete globalThis.navigator;await rm(temporary,{recursive:true,force:true});}
}
