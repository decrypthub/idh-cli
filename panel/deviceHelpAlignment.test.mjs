import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc';
import * as esbuild from 'esbuild-wasm';

const panel = path.dirname(fileURLToPath(import.meta.url));
const sourcePanel = process.env.IDH_DEVICE_TEST_SOURCE || panel;
const temporary = await mkdtemp(path.join(os.tmpdir(),'idh-device-help-'));
const source = path.join(sourcePanel,'src/components/DeviceDialog.vue');
const html = await readFile(source,'utf8');
const { descriptor } = parse(html,{filename:source});
const script = compileScript(descriptor,{id:'device-help-alignment'}).content;
const stub = `import {reactive} from 'vue';
export const store=reactive({usb:[],deviceSelecting:false,devicesLoading:false,devicesFailed:false,helpOpen:false});
export const calls=[],handlers={};
const invoke=async(name,...args)=>{calls.push({name,args});return handlers[name]?handlers[name](...args):name==='reconnect'?{online:true}:undefined;};
export const refreshDevices=()=>invoke('refresh');
export const addDeviceByAddress=(v)=>invoke('add',v);
export const addUsbDeviceById=(v)=>invoke('usb',v);
export const removeDeviceById=(v)=>invoke('remove',v);
export const reconnectDeviceById=(v)=>invoke('reconnect',v);
export const renameDeviceById=(id,name)=>invoke('rename',id,name);
export const toast=(v)=>calls.push({name:'toast',args:[v]});`;
const output = path.join(temporary,'component.mjs');
const build = await esbuild.build({stdin:{contents:script+"\nimport {store as fixtureStore,calls,handlers} from '../store';import {nextTick,reactive,createRenderer} from 'vue';export {fixtureStore,calls,handlers,nextTick,reactive,createRenderer};",sourcefile:source+'.ts',resolveDir:path.dirname(source),loader:'ts'},bundle:true,write:false,format:'esm',platform:'node',alias:{vue:path.join(panel,'node_modules/vue/dist/vue.runtime.esm-bundler.js'),'@vicons/ionicons5':path.join(panel,'node_modules/@vicons/ionicons5/es/index.js')},define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},plugins:[{name:'owned-device-store',setup(b){b.onResolve({filter:/^\.\.\/store$/},()=>({path:'store',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:stub,loader:'js',resolveDir:panel}));b.onLoad({filter:/@vicons.*ionicons5.*index\.(js|mjs)$/},()=>({contents:'export const ChevronDownOutline={},RefreshOutline={},PhonePortraitOutline={},AddOutline={},CreateOutline={},CheckmarkOutline={};',loader:'js'}));}}],logLevel:'silent'});
await writeFile(output,build.outputFiles[0].contents);
let count=0;
const a={key:'lan-a',id:'a',address:'http://192.0.2.1:8088',label:'Phone A',online:true,selected:true,identitySource:'connection',identityHint:'仅识别连接'};
const b={key:'usb-b',id:'b',address:'usb://own-device',label:'Phone B',online:false,selected:false,identitySource:'usb',identityHint:'USB标识'};
async function fixture(run){
 const m=await import(pathToFileURL(output).href+'?test='+(++count));
 const props=m.reactive({devices:[{...a},{...b}],failed:false,selected:a.key}),events=[];
 let vm;
 const setup=m.default.setup;
 m.default.setup=(p,c)=>{vm=setup(p,c);return()=>null;};
 const renderer=m.createRenderer({createComment:()=>({}),insert(){},remove(){},parentNode:()=>null,nextSibling:()=>null,createElement:()=>({}),createText:()=>({}),setText(){},setElementText(){},patchProp(){}});
 const app=renderer.createApp(m.default,{...props,'onSelect':key=>events.push(['select',key]),'onVisibility':value=>events.push(['visibility',value])});
 // Preserve the component's reactive props while keeping parent authority explicit.
 app.mount({});
 const instance=app._instance;
 const componentProps=instance.props;
 try {vm.openDialog();await m.nextTick();await run({m,vm,props:componentProps,events});}
 finally{app.unmount();}
}
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};

test('real SFC template compiles as a 680x560 two-column dialog, not a dropdown',()=>{
 const result=compileTemplate({source:descriptor.template.content,filename:source,id:'device-help-alignment'});
 assert.deepEqual(result.errors,[]);
 assert.match(html,/width:'min\(680px/);assert.match(html,/height:'min\(560px/);
 assert.match(html,/device-dialog-nav/);assert.match(html,/device-dialog-main/);
 assert.doesNotMatch(html,/popover device-menu/);assert.match(html,/@update:show="prepareRemove"/);
 assert.match(html,/minmax\(0,1fr\)/);assert.match(html,/text-overflow:ellipsis/);
});
test('select emits intent, keeps dialog open, and does not pretend selection succeeded',async()=>fixture(async({m,vm,props,events})=>{
 assert.equal(vm.show.value,true);assert.equal(vm.current.value.key,a.key);
 vm.pick(props.devices[1]);assert.deepEqual(events.at(-1),['select',b.key]);
 assert.equal(vm.current.value.key,a.key);assert.equal(vm.show.value,true);
 props.selected=b.key;await m.nextTick();assert.equal(vm.current.value.key,b.key);
 assert.equal(vm.show.value,true);assert.ok(events.some(x=>x[0]==='visibility'&&x[1]===true));
}));
test('USB cancellation and selecting the same existing connection return to summary without closing',async()=>fixture(async({vm,props,events})=>{
 vm.adding.value=true;vm.addMode.value='usb';vm.cancelAdd();assert.equal(vm.adding.value,false);assert.equal(vm.show.value,true);
 vm.adding.value=true;vm.renaming.value=true;vm.pick(props.devices[0]);assert.equal(vm.adding.value,false);assert.equal(vm.renaming.value,false);assert.equal(vm.show.value,true);assert.equal(events.filter(e=>e[0]==='select').length,0);
 vm.adding.value=true;vm.renaming.value=true;vm.pick(props.devices[1]);assert.equal(vm.adding.value,false);assert.equal(vm.renaming.value,false);assert.deepEqual(events.at(-1),['select',b.key]);
}));
test('busy device work prevents cancellation, flow switching and mistaken selection',async()=>fixture(async({vm,props,events})=>{
 vm.adding.value=true;vm.renaming.value=true;vm.busy.value='rename';vm.cancelAdd();vm.pick(props.devices[1]);assert.equal(vm.adding.value,true);assert.equal(vm.renaming.value,true);assert.equal(events.filter(e=>e[0]==='select').length,0);
}));
test('unconfirmed rename blocks another write rather than blindly retrying',async()=>fixture(async({m,vm})=>{
 await vm.startRename();vm.renameText.value='new name';m.handlers.rename=()=>{throw Error('connection_rename_unconfirmed');};await vm.saveRename();assert.equal(vm.renameBlocked.value,true);assert.match(vm.error.value,/结果未确认.*刷新/);await vm.saveRename();assert.equal(m.calls.filter(c=>c.name==='rename').length,1);
}));
test('offline, unknown and failed reads do not claim online; input order is not mutated',async()=>fixture(async({vm,props})=>{
 const order=props.devices.map(d=>d.key);assert.equal(vm.statusLabel(props.devices[1]),'未连接');
 assert.equal(vm.statusLabel({...a,online:null}),'状态未确认');props.failed=true;
 assert.equal(vm.statusLabel(props.devices[0]),'状态未刷新');assert.equal(vm.dotClass(props.devices[0]),'');
 assert.deepEqual(props.devices.map(d=>d.key),order);assert.equal(vm.usb.value.length,0);
}));
test('LAN add trims input, preserves backend authority, and rejects duplicate in-flight adds',async()=>fixture(async({m,vm})=>{
 const wait=deferred();m.handlers.add=()=>wait.promise;vm.address.value='  192.0.2.7:8088  ';vm.adding.value=true;
 const first=vm.add();await vm.add();assert.equal(m.calls.filter(c=>c.name==='add').length,1);
 assert.deepEqual(m.calls[0],{name:'add',args:['192.0.2.7:8088']});wait.resolve();await first;
 assert.equal(vm.address.value,'');assert.equal(vm.adding.value,false);
 assert.match(m.calls.find(c=>c.name==='toast').args[0],/连接记录已添加/);
}));
test('closing and reopening suppresses late add errors and preserves a new input',async()=>fixture(async({m,vm})=>{
 const wait=deferred();m.handlers.add=()=>wait.promise;vm.address.value='192.0.2.7:8088';const task=vm.add();
 vm.show.value=false;await m.nextTick();vm.show.value=true;await m.nextTick();vm.address.value='192.0.2.8:8088';
 wait.reject(Error('invalid_address'));await task;assert.equal(vm.error.value,'');assert.equal(vm.address.value,'192.0.2.8:8088');
}));
test('rename errors keep the draft and target changes cancel old rename UI',async()=>fixture(async({m,vm,props})=>{
 await vm.startRename();vm.renameText.value='my name';m.handlers.rename=()=>{throw Error('invalid_connection_label');};await vm.saveRename();
 assert.equal(vm.renaming.value,true);assert.equal(vm.renameText.value,'my name');assert.match(vm.error.value,/64/);
 const wait=deferred();m.handlers.rename=()=>wait.promise;const task=vm.saveRename();props.selected=b.key;await m.nextTick();
 wait.resolve();await task;assert.equal(vm.renaming.value,false);assert.equal(vm.error.value,'');
 assert.equal(m.calls.filter(c=>c.name==='toast').length,0);
}));
test('remove confirms the captured device and never removes a changed target',async()=>fixture(async({m,vm,props})=>{
 vm.prepareRemove(true);props.selected=b.key;await m.nextTick();await vm.confirmRemove();
 assert.equal(m.calls.filter(c=>c.name==='remove').length,0);assert.match(vm.error.value,/选择已变化/);
 vm.prepareRemove(true);await vm.confirmRemove();assert.deepEqual(m.calls.find(c=>c.name==='remove').args,[b.key]);
}));
test('USB add uses the chosen UDID and failed reconnect is not a success toast',async()=>fixture(async({m,vm})=>{
 await vm.addUsb('owned-udid');assert.deepEqual(m.calls.find(c=>c.name==='usb').args,['owned-udid']);
 m.handlers.reconnect=()=>({online:false,error:'unreachable'});await vm.reconnect(a);
 assert.match(vm.error.value,/无法连接/);assert.equal(m.calls.filter(c=>c.name==='toast'&&c.args[0].includes('已连接')).length,0);
}));
test('refresh failure retains supplied device rows and exposes retryable error',async()=>fixture(async({m,vm,props})=>{
 m.handlers.refresh=()=>{m.fixtureStore.devicesFailed=true;};await vm.refresh();
 assert.match(vm.error.value,/设备列表读取失败/);assert.equal(props.devices.length,2);
}));
test('help uses IDH external official/community/GitHub links and retains font disclosure',async()=>{
 const help=await readFile(path.join(sourcePanel,'src/components/HelpDialog.vue'),'utf8');
 const support=await import(pathToFileURL(path.join(sourcePanel,'src/support.ts')).href);
 assert.deepEqual(support.SUPPORT_LINKS.map(x=>x.url),['https://ios.decrypthub.com','https://decrypthub.cn','https://github.com/decrypthub/IOSDecryptHub']);
 assert.match(help,/target="_blank" rel="noopener noreferrer"/);assert.match(help,/:href="item.url"/);
 assert.match(help,/OFL.txt\?raw/);assert.match(help,/<details class="font-license">/);
 assert.doesNotMatch(help,/采集设置|先选择设备与应用|电脑端版本\s*\{\{/);
 const {descriptor:d}=parse(help,{filename:'HelpDialog.vue'});assert.deepEqual(compileTemplate({source:d.template.content,filename:'HelpDialog.vue',id:'help'}).errors,[]);
});
test.after(async()=>{await rm(temporary,{recursive:true,force:true});});
