// Actual DeviceMenu/SettingsPanel SFC templates + store/API; only widget/theme adapters are host stubs.
import {mkdtemp,readFile,rm} from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {fileURLToPath,pathToFileURL} from 'node:url';
import {parse,compileScript} from '@vue/compiler-sfc';import * as esbuild from 'esbuild-wasm';
const dependencies=path.dirname(fileURLToPath(import.meta.url));
export async function withPolish(component,action,options={}) {
 const panel=path.join(options.sourceRoot||process.env.IDH_POLISH_SOURCE_ROOT||path.dirname(dependencies),'panel');
 const temporary=await mkdtemp(path.join(os.tmpdir(),'idh-polish-')),output=path.join(temporary,'polish.mjs');
 await esbuild.build({stdin:{contents:"import DeviceMenu from './src/components/DeviceMenu.vue';import SettingsPanel from './src/components/SettingsPanel.vue';import {store,setHidden,hiddenHooks,toasts} from './src/store';import {setDeviceContext} from './src/api';import {createRenderer,nextTick,h} from 'vue';export {DeviceMenu,SettingsPanel,store,setHidden,hiddenHooks,toasts,setDeviceContext,createRenderer,nextTick,h};",resolveDir:panel,loader:'ts'},outfile:output,bundle:true,platform:'node',format:'esm',mainFields:['module','main'],nodePaths:[path.join(dependencies,'node_modules')],alias:{vue:path.join(dependencies,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},plugins:[{name:'polish-production-sfc',setup(build){
  build.onResolve({filter:/^naive-ui$/},()=>({path:'widgets',namespace:'polish-adapter'}));
  build.onResolve({filter:/(?:^|\/)appearance$/},()=>({path:'theme',namespace:'polish-adapter'}));
  build.onLoad({filter:/.*/,namespace:'polish-adapter'},args=>({loader:'js',contents:args.path==='theme'?"import {ref} from 'vue';export const isDark=ref(false);export const appearance=ref('system');export function setAppearance(){}":"export const NPopconfirm={inheritAttrs:false,setup(_,c){return()=>c.slots.default?.()}};",resolveDir:panel}));
  build.onLoad({filter:/\.vue$/},async args=>{
   if(!['DeviceMenu.vue','SettingsPanel.vue'].includes(path.basename(args.path)))return {contents:'export default {render(){return null}}',loader:'js'};
   const {descriptor}=parse(await readFile(args.path,'utf8'),{filename:args.path});return {contents:compileScript(descriptor,{id:path.basename(args.path),inlineTemplate:true}).content,loader:'ts',resolveDir:path.dirname(args.path)};
  });
 }}],logLevel:'silent'});
 const keys=['document','location','localStorage','fetch','window','setTimeout'],saved=Object.fromEntries(keys.map(key=>[key,globalThis[key]])),values=new Map(Object.entries(options.storageValues||{})),storageReads=[],calls=[];let app;
 globalThis.document={querySelector:()=>null,createElement:()=>({}),addEventListener(){},removeEventListener(){}};globalThis.location={origin:'http://fixture',hash:''};globalThis.localStorage={getItem:key=>{storageReads.push(key);return values.get(key)??null;},setItem:(key,value)=>values.set(key,String(value))};globalThis.window={addEventListener(){},removeEventListener(){}};globalThis.setTimeout=(...args)=>{const handle=saved.setTimeout(...args);handle.unref?.();return handle;};
 globalThis.fetch=async(url,init={})=>{calls.push({url,method:init.method||'GET',body:init.body?JSON.parse(init.body):null});if(options.fetch)return options.fetch(url,init);return Response.json(url==='/api/apps'?{ok:true,apps:[{bundleId:'com.fixture'}],recorded:[]}:{devices:[{id:'device-a',address:'a',selected:true,online:true}],usb:options.usbAfterRefresh||[]});};
 try {
  const m=await import(pathToFileURL(output));m.store.selectedDeviceKey='device-a';m.setDeviceContext('device-a');m.store.chosenPkg='com.fixture';m.store.devices=[];m.store.usb=options.usb||[];m.store.devicesLoading=false;m.store.settingsSection='display';m.store.capItems=[{seq:1,timeMs:1000,category:0,kind:'crypto',algorithm:'SHA-256'}];
  const element=type=>({type,props:{},children:[],text:'',parent:null});
  const remove=node=>{if(node.parent){const i=node.parent.children.indexOf(node);if(i>=0)node.parent.children.splice(i,1);}node.parent=null;};
  const renderer=m.createRenderer({createElement:element,createText:text=>({...element('#text'),text}),createComment:text=>({...element('#comment'),text}),insert(node,parent,anchor){remove(node);const i=anchor?parent.children.indexOf(anchor):-1;if(i<0)parent.children.push(node);else parent.children.splice(i,0,node);node.parent=parent;},remove,parentNode:node=>node.parent,nextSibling:node=>node.parent?.children[node.parent.children.indexOf(node)+1]||null,setText(node,text){node.text=text;},setElementText(node,text){node.children=[];node.text=text;},patchProp(node,key,_old,value){node.props[key]=value;}});
  const tree=element('root');app=renderer.createApp(m[component],component==='DeviceMenu'?{devices:[],failed:false,selected:''}:{});
  const button={inheritAttrs:false,setup:(_,context)=>()=>m.h('button',context.attrs,context.slots.default?.())};
  const slot={inheritAttrs:false,setup:(_,context)=>()=>context.slots.default?.()};
  app.component('n-button',button);for(const name of ['n-icon','n-input','n-popconfirm','n-radio-group','n-radio-button'])app.component(name,slot);
  app.mount(tree);const settle=async()=>{for(let i=0;i<5;i++){await new Promise(resolve=>setImmediate(resolve));await m.nextTick();}};
  const text=node=>node.type==='#comment'?'':(node.text||'')+node.children.map(text).join('');
  const nodes=()=>{const all=[];const visit=node=>{all.push(node);node.children.forEach(visit);};visit(tree);return all;};
  const click=async predicate=>{const node=nodes().find(node=>node.type==='button'&&(typeof predicate==='string'?text(node).trim()===predicate:predicate(node,text(node))));if(!node)throw Error('Button not found: '+predicate);const event={stopPropagation(){},preventDefault(){},currentTarget:node};await node.props.onClick?.(event);await settle();};
  await settle();await action({m,tree,calls,values,storageReads,nodes,text:()=>text(tree),click,settle});
 } finally {app?.unmount();for(const key of keys){if(saved[key]===undefined)delete globalThis[key];else globalThis[key]=saved[key];}await rm(temporary,{recursive:true,force:true});}
}
