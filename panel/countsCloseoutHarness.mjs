// The real App + CapturePanel SFCs, including KeepAlive; only host widgets and unrelated tools are adapters.
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parse,compileScript,compileTemplate} from '@vue/compiler-sfc';
import * as esbuild from 'esbuild-wasm';

const dependencies=path.dirname(fileURLToPath(import.meta.url));
export const BOARDS={crypto:'cc',system:'sy',net:'nt',keychain:'kc'};
export const record=(kind,seq,extra={})=>({seq,timeMs:seq*1000,category:{crypto:0,system:5,net:6,keychain:7}[kind],
  kind:kind==='crypto'?'crypto':'observation',algorithm:{crypto:'MD5',system:'stat',net:'HTTP',keychain:'SecItemCopyMatching'}[kind],
  operation:kind==='net'?'GET':'read',detail:kind==='net'?'GET https://owned.example.test/fixture\n':'owned fixture',inputHex:'414243',inLen:3,...extra});
export const toolRecord=(kind,seq)=>record(kind,seq,kind==='system'?{detail:'/var/db/idhjd-v1/owned-fixture'}:{algorithm:'SOCKET',operation:'connect',detail:'fd=7 127.0.0.1:8088 result=ok'});

export async function withCounts(action,options={}) {
 const panel=path.join(process.env.IDH_COUNTS_SOURCE_ROOT||path.dirname(dependencies),'panel');
 const temporary=await mkdtemp(path.join(os.tmpdir(),'idh-count-closeout-')),output=path.join(temporary,'app.mjs');
 await esbuild.build({stdin:{contents:`import App from './src/App.vue';import CapturePanel from './src/components/CapturePanel.vue';import {store,setHidden,hiddenHooks,savePanelDisplay} from './src/store';import {setDeviceContext} from './src/api';import {categoryKey,hookKey} from './src/observations';import {createRenderer,h,nextTick} from 'vue';export {App,CapturePanel,store,setHidden,hiddenHooks,savePanelDisplay,setDeviceContext,categoryKey,hookKey,createRenderer,h,nextTick};`,resolveDir:panel,loader:'ts'},outfile:output,bundle:true,platform:'node',format:'esm',mainFields:['module','main'],nodePaths:[path.join(dependencies,'node_modules')],alias:{vue:path.join(dependencies,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},loader:{'.svg':'dataurl'},define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},plugins:[{name:'counts-real-sfc',setup(build){
  build.onResolve({filter:/^naive-ui$/},()=>({path:'widgets',namespace:'counts-host'}));
  build.onResolve({filter:/(?:^|\/)appearance$/},()=>({path:'appearance',namespace:'counts-host'}));
  build.onLoad({filter:/.*/,namespace:'counts-host'},args=>({loader:'js',resolveDir:panel,contents:args.path==='appearance'?"import {ref} from 'vue';export const isDark=ref(false);export function useAppearance(){}":`import {h,cloneVNode} from 'vue';export const darkTheme=null,zhCN={},dateZhCN={};export const NPopover={inheritAttrs:false,props:['show'],emits:['update:show'],setup:(p,c)=>()=>h('div',{...c.attrs,class:'fixture-popover'},[c.slots.trigger?.().map(v=>cloneVNode(v,{onClick:()=>c.emit('update:show',!p.show)})),p.show?c.slots.default?.():null])};export const NModal={props:['show'],setup:(p,c)=>()=>p.show?[c.slots.default?.(),c.slots.footer?.()]:null};export const NAlert={setup:(_,c)=>()=>c.slots.default?.()};`}));
  build.onLoad({filter:/\.vue$/},async args=>{
   if(!['App.vue','CapturePanel.vue'].includes(path.basename(args.path)))return {contents:'export default {render(){return null}}',loader:'js'};
   const {descriptor}=parse(await readFile(args.path,'utf8'),{filename:args.path});
   const compiled=compileScript(descriptor,{id:'counts-'+path.basename(args.path)});
   const template=compileTemplate({source:descriptor.template.content,filename:args.path,id:'counts-'+path.basename(args.path),compilerOptions:{bindingMetadata:compiled.bindings}});
   if(template.errors.length)throw Error(JSON.stringify(template.errors));
   const isApp=path.basename(args.path)==='App.vue';
   return {contents:compiled.content.replace('export default','const component=')+'\n'+template.code.replace('export function render','function render')+`\ncomponent.render=render;const originalSetup=component.setup;component.setup=(p,c)=>{const state=originalSetup(p,c);${isApp?'globalThis.__idhCountsAppState=state;':'globalThis.__idhCountsBoards[p.kind]=state;'}return state;};export default component;`,loader:'ts',resolveDir:path.dirname(args.path)};
  });
 }}],logLevel:'silent'});
 const keys=['document','location','localStorage','fetch','window','confirm','setTimeout','requestAnimationFrame','Element','__idhCountsBoards','__idhCountsAppState'];
 const saved=Object.fromEntries(keys.map(k=>[k,globalThis[k]]));
 const originalCreate=URL.createObjectURL,originalRevoke=URL.revokeObjectURL,blobs=new Map(),downloads=[],values=new Map(),calls=[],siblings=new Set();let app;
 globalThis.__idhCountsBoards={};
 globalThis.location={origin:'http://owned-count-fixture',hash:''};
 globalThis.localStorage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v))};
 globalThis.window={addEventListener(){},removeEventListener(){},getComputedStyle:()=>({transitionDelay:'0s',transitionDuration:'0s',animationDelay:'0s',animationDuration:'0s',transitionProperty:''})};
 globalThis.requestAnimationFrame=callback=>setImmediate(callback);
 globalThis.Element=class HostElement {};
 globalThis.confirm=()=>true;
 globalThis.setTimeout=(...args)=>{const timer=saved.setTimeout(...args);timer.unref?.();return timer;};
 globalThis.document={title:'',querySelector:()=>null,getElementById:()=>null,addEventListener(){},removeEventListener(){},body:{appendChild(){}},createElement:()=>({href:'',download:'',click(){downloads.push({name:this.download,blob:blobs.get(this.href)});},remove(){}})};
 URL.createObjectURL=blob=>{const key='blob:fixture-'+blobs.size;blobs.set(key,blob);return key;};URL.revokeObjectURL=()=>{};
 globalThis.fetch=async(input,init={})=>{calls.push({url:String(input),method:init.method||'GET'});if(options.fetch)return options.fetch(input,init);return Response.json(new URL(String(input),'http://fixture').pathname.endsWith('/health')?{ok:true,service:'idhjd',apps:[]}:{events:[],hasOlder:0});};
 try {
  const m=await import(pathToFileURL(output));m.store.selectedDeviceKey='owned-a';m.setDeviceContext('owned-a');m.store.chosenPkg='com.owned.fixture';
  m.store.devices=[{key:'owned-a',id:'owned-a',address:'http://owned-a',label:'Owned A',online:true,selected:true},{key:'owned-b',id:'owned-b',address:'http://owned-b',label:'Owned B',online:true,selected:false}];
  m.store.apps=[{bundleId:'com.owned.fixture',name:'Owned fixture'},{bundleId:'com.owned.other',name:'Owned other'}];m.store.capItems=options.records||[];m.store.devicesLoading=false;m.store.wsState='live';
  const node=(type,text='')=>({type,text,props:{},children:[],parent:null,nodeType:type.startsWith('#')?3:1,classList:{add(){},remove(){}},style:{},addEventListener(){},removeEventListener(){},getBoundingClientRect(){return {top:0,left:0,bottom:0,right:0,width:0,height:0};},get options(){return this.children.filter(n=>n.type==='option');}});
  const remove=n=>{if(n.parent){const i=n.parent.children.indexOf(n);if(i>=0)n.parent.children.splice(i,1);}n.parent=null;};
  const renderer=m.createRenderer({createElement:node,createText:t=>node('#text',t),createComment:t=>node('#comment',t),insert(n,p,a){remove(n);const i=a?p.children.indexOf(a):-1;if(i<0)p.children.push(n);else p.children.splice(i,0,n);n.parent=p;},remove,parentNode:n=>n.parent,nextSibling:n=>n.parent?.children[n.parent.children.indexOf(n)+1]||null,setText(n,t){n.text=t;},setElementText(n,t){n.text=t;n.children=[];},patchProp(n,k,_o,v){n.props[k]=v;if(k==='value')n.value=v;}});
  const tree=node('root');app=renderer.createApp(m.App);
  const slot={inheritAttrs:false,setup:(_,c)=>()=>c.slots.default?.()};
  const button={inheritAttrs:false,setup:(_,c)=>()=>m.h('button',c.attrs,c.slots.default?.())};
  const tooltip={inheritAttrs:false,setup:(_,c)=>()=>c.slots.trigger?.()};
  const modal={props:['show'],inheritAttrs:false,setup:(p,c)=>()=>p.show?[c.slots.default?.(),c.slots.footer?.()]:null};
  app.component('n-button',button);app.component('n-tooltip',tooltip);app.component('n-modal',modal);
  for(const name of ['n-config-provider','n-input','n-icon','n-switch','n-select','n-radio-group','n-radio-button','n-date-picker','n-input-number'])app.component(name,slot);
  app.mount(tree);
  const settle=async()=>{for(let i=0;i<4;i++){await new Promise(r=>setImmediate(r));await m.nextTick();}};
  const text=n=>n?.type==='#comment'?'':(n?.text||'')+(n?.children||[]).map(text).join('');
  const all=()=>{const result=[];const visit=n=>{result.push(n);n.children.forEach(visit);};visit(tree);return result;};
  const classHas=(n,v)=>String(n.props.class||'').split(/\s+/).includes(v);
  const within=(n,v)=>{for(let p=n;p;p=p.parent)if(classHas(p,v))return true;return false;};
  const states=globalThis.__idhCountsBoards;
  const board=async kind=>{m.store.view=BOARDS[kind];await settle();return states[kind];};
  const summary=()=>text(all().find(n=>classHas(n,'log-summary')));
  const rows=()=>all().filter(n=>n.props['data-event-seq']).map(n=>Number(n.props['data-event-seq']));
  const count=kind=>{const nav=all().find(n=>n.type==='button'&&n.props['aria-label']==={crypto:'加解密',system:'系统',net:'网络',keychain:'Keychain'}[kind]);return Number(text(all().find(n=>classHas(n,'nav-event-count')&&withinNode(n,nav))).replace(/,/g,''));};
  function withinNode(n,ancestor){for(let p=n;p;p=p.parent)if(p===ancestor)return true;return false;}
  const click=async label=>{const found=all().find(n=>n.type==='button'&&(text(n).trim()===label||n.props['aria-label']===label));if(!found)throw Error('Missing reachable action: '+label);if(found.props.disabled)throw Error('Disabled action: '+label);await found.props.onClick?.({preventDefault(){},stopPropagation(){}});await settle();};
  const mountSibling=async kind=>{const sibling=renderer.createApp(m.CapturePanel,{kind});Object.assign(sibling._context.components,app._context.components);sibling.mount(node('sibling'));siblings.add(sibling);await settle();return {state:states[kind],unmount:async()=>{sibling.unmount();siblings.delete(sibling);await settle();}};};
  const unmount=async()=>{app.unmount();app=null;await settle();};
  await settle();await action({m,states,appState:globalThis.__idhCountsAppState,board,settle,all,text,classHas,within,rows,summary,count,click,calls,downloads,mountSibling,unmount,readDownload:async i=>JSON.parse(await downloads[i].blob.text())});
 } finally {app?.unmount();for(const sibling of siblings)sibling.unmount();URL.createObjectURL=originalCreate;URL.revokeObjectURL=originalRevoke;for(const key of keys){if(saved[key]===undefined)delete globalThis[key];else globalThis[key]=saved[key];}await rm(temporary,{recursive:true,force:true});}
}
