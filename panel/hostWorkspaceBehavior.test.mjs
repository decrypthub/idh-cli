import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parse,compileScript,compileTemplate} from '@vue/compiler-sfc';
import * as esbuild from 'esbuild-wasm';

const panel=path.dirname(fileURLToPath(import.meta.url));

async function renderedHost(action, options={}) {
 const temporary=await mkdtemp(path.join(os.tmpdir(),'idh-toolbar-render-'));
 const output=path.join(temporary,'component.mjs');
 const filename=path.join(panel,'src/components/HostWorkspacePanel.vue');
 const source=await readFile(process.env.IDH_CAPTURE_SOURCE_FILE||filename,'utf8');
 const {descriptor}=parse(source,{filename});
 const script=compileScript(descriptor,{id:'actual-capture-toolbar'});
 const template=compileTemplate({source:descriptor.template.content,filename,id:'actual-capture-toolbar',compilerOptions:{bindingMetadata:script.bindings}});
 assert.deepEqual(template.errors,[]);
 const code=script.content.replace('export default','const component=')+'\n'+template.code.replace('export function render','function render')+`
component.render=render;
const actualSetup=component.setup;
component.setup=(props,context)=>{const state=actualSetup(props,context);globalThis.__idhToolbarState=state;return state;};
import {createRenderer,h,nextTick} from 'vue';export {component,createRenderer,h,nextTick};`;
 await esbuild.build({stdin:{contents:code,sourcefile:filename+'.ts',resolveDir:path.dirname(filename),loader:'ts'},outfile:output,bundle:true,platform:'node',format:'esm',mainFields:['module','main'],alias:{vue:path.join(panel,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},plugins:[{name:'toolbar-adapters',setup(build){
  build.onResolve({filter:/^naive-ui$/},()=>({path:'widgets',namespace:'toolbar'}));
  build.onLoad({filter:/.*/,namespace:'toolbar'},()=>({loader:'js',contents:`import {h} from 'vue';export const NPopover={inheritAttrs:false,props:['show'],setup:(props,context)=>()=>h('div',{...context.attrs,class:'fixture-popover'},[context.slots.trigger?.(),props.show?context.slots.default?.():null])};`}));
  build.onLoad({filter:/\.vue$/},()=>({contents:'export default {render(){return null}}',loader:'js'}));
 }}],logLevel:'silent'});
 const keys=['document','location','localStorage','fetch','confirm','__idhToolbarState'];
 const saved=Object.fromEntries(keys.map(k=>[k,globalThis[k]]));
 const values=new Map();let app;
 globalThis.document={createElement(){return {};},addEventListener(){},removeEventListener(){},querySelector(){return null;},getElementById(){return null;}};
 globalThis.location={origin:'http://fixture',hash:''};
 globalThis.localStorage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v))};
 globalThis.fetch=options.fetch;
 globalThis.confirm=()=>false;
 try {
  const m=await import(pathToFileURL(output));
  const node=(type,text='')=>({type,text,props:{},children:[],parent:null,addEventListener(){},removeEventListener(){},get options(){return this.children.filter(n=>n.type==='option');}});
  const remove=n=>{if(n.parent){const i=n.parent.children.indexOf(n);if(i>=0)n.parent.children.splice(i,1);}n.parent=null;};
  const renderer=m.createRenderer({createElement:node,createText:t=>node('#text',t),createComment:t=>node('#comment',t),insert(n,p,a){remove(n);const i=a?p.children.indexOf(a):-1;if(i<0)p.children.push(n);else p.children.splice(i,0,n);n.parent=p;},remove,parentNode:n=>n.parent,nextSibling:n=>n.parent?.children[n.parent.children.indexOf(n)+1]||null,setText(n,t){n.text=t;},setElementText(n,t){n.text=t;n.children=[];},patchProp(n,k,_o,v){n.props[k]=v;if(k==='value')n.value=v;}});
  const tree=node('root');app=renderer.createApp(m.component);
  const button={inheritAttrs:false,setup:(_,c)=>()=>m.h('button',c.attrs,c.slots.default?.())};
  const slot={inheritAttrs:false,setup:(_,c)=>()=>c.slots.default?.()};
  const modal={props:['show'],setup:(p,c)=>()=>p.show?[c.slots.default?.(),c.slots.footer?.()]:null};
  app.component('n-button',button);app.component('n-modal',modal);
  for(const name of ['n-input','n-icon','n-switch','n-select','n-radio-group','n-radio-button','n-date-picker','n-input-number','n-dropdown','n-popconfirm','n-tooltip'])app.component(name,slot);
  app.mount(tree);
  const settle=async()=>{for(let i=0;i<3;i++){await new Promise(resolve=>setImmediate(resolve));await m.nextTick();}};
  const text=n=>n.type==='#comment'?'':n.text+n.children.map(text).join('');
  const all=()=>{const result=[];const visit=n=>{result.push(n);n.children.forEach(visit);};visit(tree);return result;};
  const classHas=(n,value)=>String(n.props.class||'').split(/\s+/).includes(value);
  const within=(n,ancestor)=>{for(let p=n;p;p=p.parent)if(classHas(p,ancestor))return true;return false;};
  await settle();await action({m,state:globalThis.__idhToolbarState,all,text,within,classHas,settle});
 } finally {
  app?.unmount();for(const key of keys){if(saved[key]===undefined)delete globalThis[key];else globalThis[key]=saved[key];}
  assert.ok(path.resolve(temporary).startsWith(path.resolve(os.tmpdir())+path.sep+'idh-toolbar-render-'));
  await rm(temporary,{recursive:true,force:true});
 }
}

const documentFixture=()=>({format:'idh.host-workspace/1',createdAt:'2026-11-28T00:00:00Z',cliVersion:'1.0.0',revision:'a'.repeat(64),connections:{version:2,endpoints:[]},settings:{auto_update:true}});
function transport(mode='ok') {
 const calls=[];
 return {calls,fetch:async(path,init={})=>{
  calls.push({path,method:init.method||'GET',headers:new Headers(init.headers),body:init.body?JSON.parse(init.body):null});
  if(path.endsWith('/diagnostics'))return Response.json({ok:true,cliVersion:'1.0.0',mcpProvider:'CLI',deviceProtocol:'idh.device/1',checkedAt:'2026-11-28',devices:[{connectionId:'owned-device',label:'Owned phone',deviceApi:'http://owned:8088/api/device',transport:'lan',online:true,contractMatches:true,registeredProcesses:1,productContract:{productVersion:'2.0.0'}}]});
  if(path.endsWith('/restore'))return mode==='conflict'?Response.json({error:'host_configuration_conflict'},{status:409}):Response.json({ok:true,revision:'b'.repeat(64),recoveryFile:'owned-recovery.json',requiresReload:true});
  return Response.json(documentFixture());
 }};
}
const file=(document=documentFixture())=>({target:{files:[{name:'owned-backup.json',size:1024,text:async()=>JSON.stringify(document)}],value:'original'}});
test('actual host workspace shows real connection status and identifies CLI as MCP provider',async()=>{
 const io=transport();await renderedHost(async({all,text,settle})=>{
  await settle();const joined=all().map(text).join(' ');assert.match(joined,/MCP 由 CLI 提供/);assert.match(joined,/Owned phone/);assert.match(joined,/连接正常/);assert.match(joined,/api\/device/);
  assert.equal(io.calls[0].headers.has('X-IDH-Device'),false,'host configuration must not follow the currently selected phone');
 },{fetch:io.fetch});
});
test('actual restore previews current revision and cancel never posts',async()=>{
 const io=transport();await renderedHost(async({state,settle})=>{
  const imported=documentFixture();imported.revision='f'.repeat(64);await state.selectFile(file(imported));await settle();assert.ok(state.preview.value);assert.equal(state.preview.value.revision,'a'.repeat(64));state.preview.value=null;await settle();assert.equal(io.calls.filter(x=>x.method==='POST').length,0);
 },{fetch:io.fetch});
});
test('actual confirmed restore sends explicit confirmation and keeps phone state out of the request',async()=>{
 const io=transport();await renderedHost(async({state,settle})=>{
  await state.selectFile(file());await state.confirmRestore();await settle();const posts=io.calls.filter(x=>x.method==='POST');assert.equal(posts.length,1);assert.equal(posts[0].body.confirmed,true);assert.equal(posts[0].body.expectedRevision,'a'.repeat(64));assert.equal(posts[0].headers.has('X-IDH-Device'),false);assert.equal(state.preview.value,null);assert.equal(state.reloadNeeded.value,true);
 },{fetch:io.fetch});
});
test('actual conflict blocks retries and retains the pending backup for review',async()=>{
 const io=transport('conflict');await renderedHost(async({state,settle})=>{
  await state.selectFile(file());await state.confirmRestore();await state.confirmRestore();await settle();assert.equal(io.calls.filter(x=>x.method==='POST').length,1);assert.equal(state.blocked.value,true);assert.ok(state.preview.value);assert.match(state.error.value,/未自动重试/);
 },{fetch:io.fetch});
});
test('actual invalid/oversized host backup is rejected before reading or writing host files',async()=>{
 const io=transport();await renderedHost(async({state,settle})=>{
  let read=false;await state.selectFile({target:{files:[{name:'huge.json',size:262145,text:async()=>{read=true;return '{}'}}],value:''}});assert.equal(read,false);assert.match(state.error.value,/256 KiB/);await state.selectFile(file({...documentFixture(),format:'other'}));await settle();assert.equal(state.preview.value,null);assert.equal(io.calls.filter(x=>x.method==='POST').length,0);
 },{fetch:io.fetch});
});


test('actual restore rejects v1 and string endpoints without posting or previewing',async()=>{
 const io=transport();await renderedHost(async({state,settle})=>{
  for(const connections of [{version:1,endpoints:['http://owned:8088/api/mcp']},{version:2,endpoints:['http://owned:8088/api/device']}]){
   await state.selectFile(file({...documentFixture(),connections}));await settle();assert.equal(state.preview.value,null);assert.ok(state.error.value);
  }
  assert.equal(io.calls.filter(x=>x.method==='POST').length,0);
 },{fetch:io.fetch});
});
