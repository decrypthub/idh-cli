import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parse,compileScript,compileTemplate} from '@vue/compiler-sfc';
import * as esbuild from 'esbuild-wasm';

const panel=path.dirname(fileURLToPath(import.meta.url));

async function renderedCapture(action, options={}) {
 const temporary=await mkdtemp(path.join(os.tmpdir(),'idh-toolbar-render-'));
 const output=path.join(temporary,'component.mjs');
 const filename=path.join(panel,'src/components',options.detail?'CapDetail.vue':'CapturePanel.vue');
 const source=await readFile(process.env.IDH_CAPTURE_SOURCE_FILE||filename,'utf8');
 const {descriptor}=parse(source,{filename});
 const script=compileScript(descriptor,{id:'actual-capture-toolbar'});
 const template=compileTemplate({source:descriptor.template.content,filename,id:'actual-capture-toolbar',compilerOptions:{bindingMetadata:script.bindings}});
 assert.deepEqual(template.errors,[]);
 const code=script.content.replace('export default','const component=')+'\n'+template.code.replace('export function render','function render')+`
component.render=render;
const actualSetup=component.setup;
component.setup=(props,context)=>{const state=actualSetup(props,context);globalThis.__idhToolbarState=state;return state;};
import {createRenderer,h,nextTick} from 'vue';export {component,store,createRenderer,h,nextTick};`;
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
 globalThis.fetch=async()=>Response.json({events:[],hasOlder:0});
 globalThis.confirm=()=>false;
 try {
  const m=await import(pathToFileURL(output));
  m.store.selectedDeviceKey='owned-device';m.store.chosenPkg='com.fixture';
  m.store.devices=[{key:'owned-device',id:'owned-device',address:'http://fixture-device',label:'Owned fixture',online:true,selected:true}];
  m.store.apps=[{bundleId:'com.fixture',name:'Fixture'}];m.store.capItems=[];
  const node=(type,text='')=>({type,text,props:{},children:[],parent:null,addEventListener(){},removeEventListener(){},get options(){return this.children.filter(n=>n.type==='option');}});
  const remove=n=>{if(n.parent){const i=n.parent.children.indexOf(n);if(i>=0)n.parent.children.splice(i,1);}n.parent=null;};
  const renderer=m.createRenderer({createElement:node,createText:t=>node('#text',t),createComment:t=>node('#comment',t),insert(n,p,a){remove(n);const i=a?p.children.indexOf(a):-1;if(i<0)p.children.push(n);else p.children.splice(i,0,n);n.parent=p;},remove,parentNode:n=>n.parent,nextSibling:n=>n.parent?.children[n.parent.children.indexOf(n)+1]||null,setText(n,t){n.text=t;},setElementText(n,t){n.text=t;n.children=[];},patchProp(n,k,_o,v){n.props[k]=v;if(k==='value')n.value=v;}});
  const tree=node('root');app=renderer.createApp(m.component,options.detail?{detail:options.record}:{kind:options.kind||'crypto'});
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

test('actual rendered toolbar has no standalone export button; export entry exists only inside the more menu',async()=>{
 await renderedCapture(async({state,all,text,within,classHas,settle})=>{
  assert.equal(all().filter(n=>n.type==='button'&&classHas(n,'export-trigger')).length,0,'old standalone export trigger must not render');
  assert.equal(all().filter(n=>n.type==='button'&&text(n).trim()==='导出已加载记录').length,0,'closed toolbar must not expose loaded-record Export');
  assert.equal(all().filter(n=>n.type==='button'&&text(n).trim()==='归档导出…').length,0);
  state.moreOpen.value=true;await settle();
  const exports=all().filter(n=>n.type==='button'&&text(n).trim()==='导出已加载记录');
  assert.equal(exports.length,1);assert.ok(within(exports[0],'capture-more-body'));
  const archive=all().filter(n=>n.type==='button'&&text(n).trim()==='归档导出…');
  assert.equal(archive.length,1);assert.ok(within(archive[0],'capture-more-body'));
  await archive[0].props.onClick();await settle();
  assert.equal(state.moreOpen.value,false);assert.equal(state.exportOpen.value,true);assert.equal(state.exportScope.value,'archive-matches');
  assert.equal(all().filter(n=>classHas(n,'export-options')).length,1,'secondary archive panel remains available');
  assert.equal(all().filter(n=>n.type==='button'&&text(n).trim()==='导出已加载记录').length,0,'secondary archive panel must not restore the old toolbar trigger');
 });
});

const statFixture={seq:796643,timeMs:1000,category:5,kind:'observation',algorithm:'stat',operation:'已隐藏',detail:'/owned/fixture.plist'};
test('actual native #796643 stat title renders in the function column and matches the actual detail header',async()=>{
 await renderedCapture(async({m,all,text,classHas,settle})=>{
  m.store.capItems=[statFixture];await settle();
  const row=all().find(n=>n.props['data-event-seq']===796643);assert.ok(row);
  const title=all().find(n=>n.parent?.parent===row&&classHas(n,'algo'));assert.ok(title);
  assert.equal(text(title),'stat');assert.ok(classHas(title,'record-title'));assert.equal(title.props['data-title-source'],'algorithm');
  assert.ok(all().some(n=>n.type==='span'&&text(n)==='函数'),'the native title matches the visible function-column heading');
  const css=await readFile(path.join(panel,'src/capture-reference.css'),'utf8');
  assert.match(css,/\.capture-workspace:not\(\.detail-open\) \.row \.record-title\{display:block;grid-column:2;grid-row:1;/,'the rendered title class is explicitly mapped into the function grid cell');
  m.store.capItems=[statFixture,{...statFixture,seq:796644,algorithm:'',operation:'stat'}];await settle();
  const fallbackRow=all().find(n=>n.props['data-event-seq']===796644);
  const fallbackTitle=all().find(n=>n.parent?.parent===fallbackRow&&classHas(n,'record-title'));
  assert.equal(text(fallbackTitle),'stat');assert.equal(fallbackTitle.props['data-title-source'],'operation');
 },{kind:'system'});
 await renderedCapture(async({all,text})=>{assert.ok(all().some(n=>n.type==='h2'&&text(n).includes('#796643 stat')));},{detail:true,record:statFixture});
});
test('actual crypto list and detail label an operation-only record as a call rather than an algorithm',async()=>{
 const record={seq:9,timeMs:1000,category:0,kind:'crypto',algorithm:'',operation:'CC_SHA256_Update'};
 await renderedCapture(async({m,all,text,classHas,settle})=>{
  m.store.capItems=[record];await settle();
  const title=all().find(n=>classHas(n,'record-title'));
  assert.equal(text(title),'调用 · CC_SHA256_Update');assert.equal(title.props['data-title-source'],'operation');
 });
 await renderedCapture(async({all,text})=>{assert.ok(all().some(n=>n.type==='h2'&&text(n).includes('调用 · CC_SHA256_Update')));},{detail:true,record});
});

test('actual empty window copy never claims the app has no history and offers a bounded retained-record read',async()=>{
 await renderedCapture(async({m,all,text,state,settle})=>{
  assert.match(text(all()[0]),/当前已加载窗口/);assert.doesNotMatch(text(all()[0]),/还没有加解密记录/);
  assert.ok(all().some(n=>n.type==='button'&&text(n)==='读取设备保留记录'));
  state.filter.q='MD5';await settle();assert.match(text(all()[0]),/当前已加载窗口.*筛选/);
  state.filter.q='';state.filter.paused=true;await settle();assert.match(text(all()[0]),/暂停快照/);
  assert.ok(all().some(n=>n.type==='button'&&text(n)==='继续刷新'));
  state.filter.paused=false;m.store.wsState='fail';await settle();
  assert.match(text(all()[0]),/连接暂不可用.*当前已加载窗口/);assert.match(text(all()[0]),/恢复连接/);
  const requests=[];
  globalThis.fetch=async input=>{
   const url=new URL(String(input),'http://fixture');requests.push(url);
   return Response.json(url.pathname.endsWith('/health')?{ok:true,service:'idhjd',apps:[]}:{events:[{seq:3,timeMs:1000,category:0,kind:'crypto',algorithm:'MD5'}],hasOlder:0});
  };
  m.store.wsState='live';await settle();
  const read=all().find(n=>n.type==='button'&&text(n)==='读取设备保留记录');assert.ok(read);assert.ok(!read.props.disabled);
  await read.props.onClick();await settle();
  assert.ok(all().some(n=>n.props['data-event-seq']===3),'the empty-state action reads retained events through the real component path');
  const pages=requests.filter(url=>url.pathname.endsWith('/events'));assert.equal(pages.length,1);
  assert.equal(pages[0].searchParams.get('limit'),'200');assert.equal(pages[0].searchParams.get('categories'),'0,1,2,3,8');
  assert.ok(!requests.some(url=>/clear|delete/.test(url.pathname)),'recovery reads must be non-destructive');
 });
});


test('actual paused system footer tracks both appended history batches, not the unrelated live store window',async()=>{
 await renderedCapture(async({m,state,all,text,classHas,settle})=>{
  const record=seq=>({seq,timeMs:1000,category:5,kind:'observation',algorithm:'stat',operation:'已隐藏',detail:'/var/db/idhjd-v1/owned-fixture'});
  const initial=[...Array.from({length:462},(_,i)=>record(799988+i)),record(800561),record(800692)];
  m.store.capItems=initial;m.store.capHasOlder.system=true;state.onPageCapChange(300);await settle();
  state.moreOpen.value=true;await settle();const expand=all().find(n=>n.type==='button'&&n.props['aria-label']==='显示工具相关记录');assert.ok(expand);await expand.props.onClick();await settle();assert.equal(state.moreOpen.value,false);
  state.filter.paused=true;await settle();
  const selected=all().find(n=>n.props['data-event-seq']===800561);assert.ok(selected);await selected.props.onClick();await settle();
  const rows=()=>all().filter(n=>n.props['data-event-seq']);
  const foot=()=>text(all().find(n=>classHas(n,'capture-list-foot')));
  assert.equal(rows().length,464);assert.match(foot(),/#799988–#800692/);
  const history=[...Array.from({length:300},(_,i)=>record(799613+i)),...Array.from({length:300},(_,i)=>record(799238+i))];
  const calls=[];
  globalThis.fetch=async input=>{
   const url=new URL(String(input),'http://fixture');
   if(url.pathname.endsWith('/health'))return Response.json({ok:true,service:'idhjd',apps:[]});
   calls.push(url);const before=Number(url.searchParams.get('before')),limit=Number(url.searchParams.get('limit'));
   const eligible=history.filter(row=>row.seq<before).sort((a,b)=>b.seq-a.seq);
   return Response.json({events:eligible.slice(0,limit),hasOlder:Number(eligible.length>limit)});
  };
  state.moreOpen.value=true;await settle();
  const earlier=all().find(n=>n.type==='button'&&text(n)==='加载更早记录');assert.ok(earlier);await earlier.props.onClick();await settle();
  assert.equal(rows().length,764);assert.equal(Math.min(...rows().map(n=>n.props['data-event-seq'])),799613);
  assert.match(foot(),/已加载历史窗口.*刷新已暂停.*#799613–#800692/);
  assert.ok(initial.every(record=>rows().some(n=>n.props['data-event-seq']===record.seq)));
  assert.equal(state.sel.value,800561);assert.equal(state.selDetail.value.seq,800561);
  m.store.capItems=[record(900001)];await settle();
  assert.equal(rows().length,764);assert.match(foot(),/#799613–#800692/);assert.doesNotMatch(foot(),/900001/);
  const list=all().find(n=>classHas(n,'cap-list'));list.scrollTop=0;list.scrollHeight=20000;list.clientHeight=500;
  list.props.onScroll({target:list});
  for(let i=0;i<20&&state.pageLoading.value;i++)await settle();
  assert.equal(rows().length,1064);assert.equal(Math.min(...rows().map(n=>n.props['data-event-seq'])),799238);
  assert.match(foot(),/已加载历史窗口.*刷新已暂停.*#799238–#800692/);
  assert.equal(state.sel.value,800561);assert.equal(state.selDetail.value.seq,800561);
  assert.ok(rows().some(n=>n.props['data-event-seq']===800561&&classHas(n,'selected')));
  assert.equal(calls.length,4);assert.ok(calls.every(url=>url.searchParams.get('categories')==='4,5'));
 },{kind:'system'});
});


test('actual crypto search matches the input preview shown from captured bytes, without substituting output',async()=>{
 await renderedCapture(async({m,state,all,text,settle})=>{
  m.store.capItems=[{seq:51,timeMs:1000,category:0,kind:'crypto',algorithm:'SHA256',operation:'digest',inputHex:'6f776e656420696e707574',outputHex:'6f7574707574206f6e6c79'}];await settle();
  assert.ok(text(all()[0]).includes('owned input'));
  state.filter.q='owned input';await settle();assert.ok(all().some(n=>n.props['data-event-seq']===51),'search must match the input preview the reader can see');
  state.filter.q='output only';await settle();assert.ok(!all().some(n=>n.props['data-event-seq']===51),'output bytes must not masquerade as input preview search');
 });
});


test('actual capture filter template has one reset action and no repeated inner heading',async()=>{
 await renderedCapture(async({state,all,text,settle})=>{
  state.advOpen.value=true;await settle();
  assert.equal(all().filter(n=>n.type==='button'&&text(n).trim()==='重置筛选').length,1);
  assert.ok(!all().some(n=>n.type==='strong'&&text(n).trim()==='事件筛选'));
 });
});

for(const kind of ['crypto','system','net','keychain']) test(`all-board quiet list: ${kind} has no inline probe notice in either display mode`,async()=>renderedCapture(async({m,state,all,text,within,classHas,settle})=>{
 const records=[{seq:11,timeMs:1000,category:0,algorithm:'MD5',kind:'crypto',inputHex:'414243',inLen:3},{seq:12,timeMs:1000,category:5,algorithm:'stat',kind:'observation',detail:'/var/db/idhjd-v1/owned-fixture.plist'},{seq:13,timeMs:1000,category:6,algorithm:'SOCKET',operation:'connect',detail:'fd=7 127.0.0.1:8088'},{seq:14,timeMs:1000,category:7,algorithm:'SecItemCopyMatching',detail:'owned fixture'}];
 m.store.capItems=records;await settle();const before=JSON.stringify(m.store.capItems);
 for(const expanded of [false,true]){state.toolProbesExpanded.value=expanded;state.moreOpen.value=false;await settle();assert.equal(all().filter(n=>classHas(n,'tool-probe-fold')).length,0);const visible=all().map(n=>n.text||'').join(' ');assert.doesNotMatch(visible,/已展开.*工具相关探测|已折叠.*工具相关探测|可能包含应用自身行为|原始记录与导出不变|可在上方展开/);assert.equal(all().filter(n=>n.type==='button'&&/^(显示|隐藏)工具相关记录/.test(text(n).trim())).length,0);}
 if(kind==='system'||kind==='net'){state.toolProbesExpanded.value=false;state.moreOpen.value=true;await settle();const toggle=all().find(n=>n.type==='button'&&n.props['aria-label']==='显示工具相关记录');assert.ok(toggle);assert.ok(within(toggle,'capture-more-body'));await toggle.props.onClick();await settle();assert.equal(state.toolProbesExpanded.value,true);assert.equal(state.moreOpen.value,false);assert.ok(all().some(n=>n.props['data-event-seq']===(kind==='system'?12:13)));}
 assert.equal(JSON.stringify(m.store.capItems),before,'display changes must not delete or edit source records');
},{kind}));
