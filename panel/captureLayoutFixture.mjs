import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {parse,compileScript,compileTemplate,compileStyle} from '@vue/compiler-sfc';
import * as esbuild from 'esbuild-wasm';

const panel=path.dirname(fileURLToPath(import.meta.url));

/** Actual SFCs, Naive widgets and shipped styles, with an isolated shell and synthetic records only. */
export async function buildCaptureLayoutFixture(directory) {
 await mkdir(directory,{recursive:true});
 const styles=[];
 const entry=`
 import {createApp,h,nextTick} from 'vue';
 import {create,NButton,NCheckbox,NConfigProvider,NDatePicker,NDropdown,NEmpty,NIcon,NInput,NInputNumber,NModal,NPopconfirm,NRadioButton,NRadioGroup,NSelect,NSpin,NSwitch,NTag,NTooltip} from 'naive-ui';
 import CapturePanel from './src/components/CapturePanel.vue';
 import {store,hiddenHooks,savePanelDisplay} from './src/store';
 const naive=create({components:[NButton,NCheckbox,NConfigProvider,NDatePicker,NDropdown,NEmpty,NIcon,NInput,NInputNumber,NModal,NPopconfirm,NRadioButton,NRadioGroup,NSelect,NSpin,NSwitch,NTag,NTooltip]});
 const forbidden=[];
 globalThis.fetch=async input=>{forbidden.push(String(input));throw Error('Layout fixture forbids all real API calls');};
 let app;
 // Geometry reads below force real layout; background-tab rAF throttling must not stall the gate.
 const settle=async()=>{await nextTick();document.body.getBoundingClientRect();};
 const record=(seq,kind,probe=false)=>({seq,timeMs:1700000000000+seq,category:{crypto:0,system:5,net:6,keychain:7}[kind],kind:kind==='crypto'?'crypto':'observation',algorithm:{crypto:'SHA256',system:'stat',net:'HTTP',keychain:'SecItemCopyMatching'}[kind],operation:kind==='crypto'?'digest':'已记录',inputHex:'616263',inLen:3,outLen:kind==='crypto'?32:0,detail:probe?'/var/db/idhjd-v1/owned-layout-fixture':'/owned/layout-fixture'});
 const fixture={
 async mount(kind,mode){
  app?.unmount();hiddenHooks.clear();
  Object.assign(store,{selectedDeviceKey:'layout-owned-device',chosenPkg:'com.owned.layout',devices:[{key:'layout-owned-device',id:'layout-owned-device',online:true,selected:true,address:'http://forbidden.invalid'}],apps:[{bundleId:'com.owned.layout',name:'Owned layout fixture'}],capItems:[],capLoading:false,wsState:'live',settingsOpen:false,appDialogOpen:false,deviceDialogOpen:false,appControlOpen:false,helpOpen:false});
  savePanelDisplay({limit:300,density:'standard'});
  store.capItems=mode==='empty'?[]:Array.from({length:30},(_,i)=>record(i+1,kind,kind==='system'&&(mode==='folded'||mode==='mixed'&&i>2)));
  const themeOverrides={common:{primaryColor:'#0d0d0d',borderRadius:'4px',fontSize:'13px',fontFamily:'var(--sans)'},Input:{heightSmall:'32px'},Button:{textColorPrimary:'#fff'}};
  app=createApp({render:()=>h(NConfigProvider,{themeOverrides},()=>h('div',{class:'app-shell'},[h('aside',{class:'side'},[h('div',{class:'side-brand'},'IDH')]),h('div',{class:'main-col'},[h('header',{class:'topbar'},'Isolated capture layout fixture'),h('main',{class:'panel-body'},[h(CapturePanel,{kind})])])]))});
  app.use(naive);app.mount('#app');await settle();await document.fonts.ready;await settle();return true;
 },
 async detail(open){const state=globalThis.__captureLayoutState;if(open)state.selectRow(state.rows.value[0]);else await state.closeDetail();await settle();},
 async expand(value){globalThis.__captureLayoutState.toolProbesExpanded.value=value;await settle();},
 async pause(value){globalThis.__captureLayoutState.filter.paused=value;await settle();},
 async filter(open){globalThis.__captureLayoutState.advOpen.value=open;await settle();},
 async menu(open){globalThis.__captureLayoutState.moreOpen.value=open;await settle();},
 forbidden,
 measure(){
  const measure=selector=>{const el=document.querySelector(selector);if(!el)return null;const rect=el.getBoundingClientRect(),style=getComputedStyle(el);return {top:rect.top,bottom:rect.bottom,left:rect.left,right:rect.right,width:rect.width,height:rect.height,display:style.display,flex:style.flex,flexGrow:style.flexGrow,overflowY:style.overflowY,minHeight:style.minHeight,clientHeight:el.clientHeight,scrollHeight:el.scrollHeight,text:el.textContent.slice(0,180)};};
  const headCells=[...document.querySelectorAll('.ledger-head>span')].map(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,text:el.textContent};});
  return {width:innerWidth,height:innerHeight,toolbar:measure('.filters'),pane:measure('.list-pane'),probe:measure('.tool-probe-fold'),head:measure('.ledger-head'),headCells,list:measure('.cap-list'),foot:measure('.capture-list-foot'),detail:measure('.capture-detail-shell'),detailPane:measure('.detail-pane'),empty:measure('.empty-row'),firstRow:measure('.cap-list .row'),rowTitle:measure('.cap-list .record-title'),rowInput:measure('.cap-list .row.crypto-row .preview,.cap-list .row:not(.crypto-row) .lens'),rowTime:measure('.cap-list .row .ts'),modal:measure('.n-card.n-modal'),resetButtons:[...document.querySelectorAll('.n-modal button')].filter(el=>el.textContent.trim()==='重置筛选').length,repeatedFilterHead:document.querySelectorAll('.advanced-filter-head').length,menuLabels:[...document.querySelectorAll('.capture-more-body button')].map(el=>el.textContent.trim()),bodyScrollHeight:document.body.scrollHeight,documentScrollHeight:document.documentElement.scrollHeight};
 }
 };
 window.captureLayoutFixture=fixture;window.captureLayoutReady=true;
 `;
 const result=await esbuild.build({stdin:{contents:entry,loader:'js',sourcefile:path.join(panel,'capture-layout-entry.mjs'),resolveDir:panel},bundle:true,write:false,format:'iife',platform:'browser',mainFields:['module','main'],define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},plugins:[{name:'actual-layout-sfc',setup(build){
  build.onLoad({filter:/\.vue$/},async args=>{
   const source=await readFile(args.path,'utf8'),id='data-v-'+createHash('sha256').update(args.path).digest('hex').slice(0,10);
   const {descriptor}=parse(source,{filename:args.path});
   const script=compileScript(descriptor,{id});
   const template=compileTemplate({source:descriptor.template.content,filename:args.path,id,scoped:descriptor.styles.some(s=>s.scoped),compilerOptions:{bindingMetadata:script.bindings}});
   if(template.errors.length)throw Error(template.errors.join('\n'));
   for(const style of descriptor.styles){
    const content=style.src?await readFile(path.resolve(path.dirname(args.path),style.src),'utf8'):style.content;
    const compiled=compileStyle({source:content,filename:args.path,id,scoped:style.scoped});
    if(compiled.errors.length)throw Error(compiled.errors.join('\n'));styles.push(compiled.code);
   }
   let code=script.content.replace('export default','const component=')+'\n'+template.code.replace('export function render','function render')+`\ncomponent.render=render;component.__scopeId=${JSON.stringify(id)};`;
   if(path.basename(args.path)==='CapturePanel.vue')code+='\nconst actualSetup=component.setup;component.setup=(props,context)=>{const state=actualSetup(props,context);globalThis.__captureLayoutState=state;return state;};';
   return {contents:code+'\nexport default component;',loader:'ts',resolveDir:path.dirname(args.path)};
  });
 }}],logLevel:'silent'});
 const global=[];
 for(const name of ['style.css','studio.css']){
  let css=await readFile(path.join(panel,'src',name),'utf8');
  css=css.replace(/url\(['"]?(\.\/assets\/[^)'"\s]+)['"]?\)/g,(_all,rel)=>`url('${new URL(rel,new URL('file:///'+path.join(panel,'src/').replaceAll('\\','/')+'/')).href}')`);
  global.push(css);
 }
 const html='<!doctype html><meta charset="utf-8"><title>IDH isolated capture layout gate</title><style>'+[...global,...styles].join('\n')+'</style><div id="app"></div><script>'+result.outputFiles[0].text.replaceAll('</script','<\\/script')+'</script>';
 const output=path.join(directory,'capture-layout.html');await writeFile(output,html,'utf8');return output;
}
