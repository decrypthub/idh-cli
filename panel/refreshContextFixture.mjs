import { createRequire } from 'node:module';
import { mkdtemp, unlink, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function runRefreshMatrix(source, dependencies) {
  const require = createRequire(import.meta.url);
  const esbuild = require(path.join(dependencies, 'esbuild-wasm'));
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'idh-refresh-context-'));
  const output = path.join(temporary, 'store.mjs');
  await esbuild.build({entryPoints:[path.join(source,'panel/src/store.ts')],outfile:output,bundle:true,format:'esm',platform:'node',
    alias:{vue:path.join(dependencies,'vue/dist/vue.runtime.esm-bundler.js')},nodePaths:[dependencies],mainFields:['module','main'],
    define:{__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},logLevel:'silent'});
  const keys=['location','history','document','window','localStorage','fetch','setInterval'];
  const saved=Object.fromEntries(keys.map(key=>[key,globalThis[key]]));
  const devices=['http://fixture-one:8088/api/device','http://fixture-two:8088/api/device'];
  const apps=['com.fixture.first','com.fixture.second'];
  const views=['cc','sy','nt','kc','files','dump'];
  const rows=[];let sequence=0;
  const settle=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
  async function fresh(hash, selected=devices[0], holdApps=false) {
    let pending=[];const values=new Map();const posts=[];
    globalThis.location={origin:'http://fixture',pathname:'/',search:'?workspace=current',hash};
    globalThis.history={replaceState(_state,_title,url){const next=new URL(url,location.origin);Object.assign(location,{pathname:next.pathname,search:next.search,hash:next.hash});}};
    globalThis.document={visibilityState:'hidden',addEventListener(){},querySelector(){return null;},createElement(){return {};}};
    globalThis.window={addEventListener(){}};
    globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value))};
    globalThis.setInterval=()=>0;
    globalThis.fetch=async(input,init={})=>{
      const url=new URL(String(input),location.origin);
      if(init.method==='POST')posts.push({path:url.pathname,body:JSON.parse(init.body)});
      if(url.pathname==='/api/devices')return Response.json({selected,devices:devices.map(id=>({id,address:id.replace('/api/device',''),kind:'device',online:true,selected:id===selected}))});
      if(url.pathname==='/api/apps'){
        const reply=()=>Response.json({ok:true,apps:apps.map(bundleId=>({bundleId,name:bundleId,running:true})),scope:apps,recorded:apps.map(bundleId=>({bundleId,count:1,running:true}))});
        if(holdApps)return await new Promise(resolve=>pending.push(()=>resolve(reply())));
        return reply();
      }
      if(url.pathname==='/health')return Response.json({ok:true,service:'idhjd',apps:[]});
      return Response.json({ok:true,scope:[],events:[],hasOlder:0});
    };
    const m=await import(pathToFileURL(output)+'?instance='+(++sequence));
    m.startPolling();await settle();
    if(!holdApps){await m.refreshDevices();await m.refreshApps();await settle();}
    return {m,posts,async release(){holdApps=false;for(const resolve of pending)resolve();pending=[];await settle();await m.refreshApps();await settle();}};
  }
  try {
    for(const device of devices)for(const view of views){
      const other=devices.find(value=>value!==device);
      const first=await fresh('#'+new URLSearchParams({device,app:apps[0]}),other);
      first.m.choosePackage(apps[1]);first.m.store.view=view;await settle();
      const hash=location.hash,params=new URLSearchParams(hash.slice(1));
      const written=params.get('device')===device&&params.get('app')===apps[1]&&params.get('view')===view;
      const restored=await fresh(hash,other);
      const actual={device:restored.m.store.selectedDeviceKey,app:restored.m.store.chosenPkg,view:restored.m.store.view};
      rows.push({case:'explicit-refresh',device,view,hash,actual,pass:written&&actual.device===device&&actual.app===apps[1]&&actual.view===view,noSelectionPostOnRestore:restored.posts.length===0});
    }
    const automatic=await fresh('');automatic.m.store.view='files';await settle();const hash=location.hash;
    const again=await fresh(hash,devices[1]);
    rows.push({case:'auto-selected-context-survives-other-default',hash,actual:{device:again.m.store.selectedDeviceKey,app:again.m.store.chosenPkg,view:again.m.store.view},pass:again.m.store.selectedDeviceKey===devices[0]&&again.m.store.chosenPkg===apps[0]&&again.m.store.view==='files'});
    const delayed=await fresh('#'+new URLSearchParams({device:devices[1],app:apps[1],view:'dump'}),devices[0],true);
    delayed.m.store.view='files';await settle();const pendingHash=location.hash;await delayed.release();
    rows.push({case:'slow-app-restore-keeps-requested-app',pendingHash,actual:{device:delayed.m.store.selectedDeviceKey,app:delayed.m.store.chosenPkg,view:delayed.m.store.view},pass:new URLSearchParams(pendingHash.slice(1)).get('app')===apps[1]&&delayed.m.store.chosenPkg===apps[1]&&delayed.m.store.view==='files'});
    const invalid=await fresh('#'+new URLSearchParams({device:devices[0],app:apps[1],view:'not-a-board'}));
    rows.push({case:'invalid-board-safe-default',pass:invalid.m.store.view==='cc'&&invalid.m.store.selectedDeviceKey===devices[0]&&invalid.m.store.chosenPkg===apps[1]});
    const switched=await fresh('#'+new URLSearchParams({device:devices[0],app:apps[1],view:'nt'}));
    await switched.m.chooseDevice(devices[1]);await settle();const switchedHash=location.hash;const selectedApp=switched.m.store.chosenPkg;
    const switchedReload=await fresh(switchedHash,devices[0]);
    rows.push({case:'device-switch-updates-entire-context',hash:switchedHash,pass:switchedReload.m.store.selectedDeviceKey===devices[1]&&switchedReload.m.store.chosenPkg===selectedApp&&switchedReload.m.store.view==='nt'});
    return {checks:rows.length,passed:rows.filter(row=>row.pass).length,failed:rows.filter(row=>!row.pass).length,rows};
  } finally {
    for(const key of keys){if(saved[key]===undefined)delete globalThis[key];else globalThis[key]=saved[key];}
    await unlink(output);await rmdir(temporary);esbuild.stop();
  }
}
