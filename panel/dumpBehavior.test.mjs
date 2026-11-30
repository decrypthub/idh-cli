import test from 'node:test';import assert from 'node:assert/strict';
import {withDump,deferred,fixtureFetch,dumpReply} from './dumpBehaviorHarness.mjs';
const deviceOf=init=>new Headers(init.headers).get('X-IDH-Device')||'device-a';
const pathOf=url=>new URL(url,'http://fixture').pathname;
function delayedFirstPair() {
 const status=deferred(),images=deferred(),signals=[];let firstStatus=true,firstImages=true;
 return {status,images,signals,fetch:async(url,init)=>{
  if(pathOf(url).endsWith('/dump/status')&&firstStatus){firstStatus=false;signals.push(init.signal);return status.promise;}
  if(pathOf(url).endsWith('/dump/images')&&firstImages){firstImages=false;signals.push(init.signal);return images.promise;}
  return fixtureFetch(url,init);
 }};
}

test('actual Dump script rejects late A status/images after same-bundle B completes; clicks use B provenance',async()=>{
 const late=delayedFirstPair();await withDump(async({m,c,settle,downloads})=>{
  m.store.selectedDeviceKey='device-b';m.setDeviceContext('device-b');await Promise.all([c.refresh(),c.refreshImages()]);await settle();
  assert.equal(c.status.value.ipaName,'device-b.zip');assert.equal(c.images.value[0].name,'device-b.dylib');
  late.status.resolve(dumpReply({state:'done',ipaReady:true,ipaName:'A.zip'},'device-a'));late.images.resolve(dumpReply({images:[{name:'A.dylib'}]},'device-a'));await settle();
  assert.equal(c.status.value.ipaName,'device-b.zip','old A must not replace completed B');assert.equal(c.images.value[0].name,'device-b.dylib');
  assert.ok(late.signals.every(signal=>signal.aborted));
  m.setDeviceContext('device-c');c.download('ipa');c.downloadImage(c.images.value[0]);assert.equal(downloads.length,2);
  for(const href of downloads){const u=new URL(href,'http://fixture');assert.equal(u.searchParams.get('__idhDevice'),'device-b');assert.equal(u.searchParams.get('processGeneration'),'generation-b');}
  assert.equal(new URL(downloads[1],'http://fixture').searchParams.get('name'),'device-b.dylib');
 },{fetch:late.fetch});
});

test('actual Dump script rejects old A failures after B ready, including error and loading finalizers',async()=>{
 const late=delayedFirstPair();await withDump(async({m,c,settle})=>{
  m.store.selectedDeviceKey='device-b';m.setDeviceContext('device-b');await Promise.all([c.refresh(),c.refreshImages()]);await settle();
  late.status.reject(Error('old A status failure'));late.images.reject(Error('old A images failure'));await settle();
  assert.equal(c.state.value,'ready');assert.equal(c.message.value,'');assert.equal(c.imagesError.value,'');assert.equal(c.status.value.ipaName,'device-b.zip');
 },{fetch:late.fetch});
});

test('actual Dump script invalidates A-B-A epochs rather than comparing device/App names alone',async()=>{
 const late=delayedFirstPair();await withDump(async({m,c,settle})=>{
  m.store.selectedDeviceKey='device-b';await settle();m.store.selectedDeviceKey='device-a';await settle();
  assert.equal(c.status.value.ipaName,'device-a.zip');
  late.status.resolve(dumpReply({state:'done',ipaReady:true,ipaName:'obsolete-A.zip'}));late.images.resolve(dumpReply({images:[{name:'obsolete-A.dylib'}]}));await settle();
  assert.equal(c.status.value.ipaName,'device-a.zip');assert.equal(c.images.value[0].name,'device-a.dylib');
 },{fetch:late.fetch});
});

test('actual Dump target change clears ready artifacts synchronously and rejects stale image clicks',async()=>{
 const b=deferred();await withDump(async({m,c,settle,downloads})=>{
  const oldImage=c.images.value[0];m.store.selectedDeviceKey='device-b';
  assert.deepEqual(c.status.value,{});assert.deepEqual(c.images.value,[]);c.download('ipa');c.downloadImage(oldImage);assert.equal(downloads.length,0);
  b.resolve(Response.json({ok:true,apps:[{bundleId:'com.fixture',pid:202,processGeneration:'generation-b'}]}));await settle();
  c.downloadImage(oldImage);assert.equal(downloads.length,0);c.downloadImage(c.images.value[0]);assert.equal(downloads.length,1);
 },{fetch:async(url,init)=>pathOf(url)==='/health'&&deviceOf(init)==='device-b'?b.promise:fixtureFetch(url,init)});
});

test('actual Dump reads and start pin explicit device, generation, signal and accept matching source headers',async()=>{
 const calls=[];await withDump(async({m,c})=>{
  assert.equal(c.state.value,'ready');assert.equal(c.status.value.binName,'device-a.bin');
  m.setDeviceContext('device-c');await c.run('bin');assert.equal(c.status.value.state,'running');assert.equal(c.starting.value,false);
  assert.ok(calls.some(call=>call.path.endsWith('/dump')&&call.method==='POST'));
  for(const call of calls){assert.equal(call.device,'device-a');assert.ok(call.signal instanceof AbortSignal);if(call.path!=='/health')assert.equal(call.generation,'generation-a');}
 },{fetch:async(url,init)=>{const u=new URL(url,'http://fixture');calls.push({path:u.pathname,generation:u.searchParams.get('processGeneration'),device:deviceOf(init),signal:init.signal,method:init.method});return fixtureFetch(url,init);}});
});

test('actual Dump start late success/failure cannot toast, schedule refresh, or unlock a newer start',async()=>{
 for(const fail of [false,true]){const old=deferred(),newer=deferred();let oldSignal,newSignal;
  await withDump(async({m,c,settle,timeouts})=>{
   const a=c.run('ipa');await settle();m.store.selectedDeviceKey='device-b';await settle();const b=c.run('bin');await settle();
   assert.equal(oldSignal.aborted,true);assert.equal(c.starting.value,true);
   if(fail)old.reject(Error('old start failed'));else old.resolve(dumpReply({started:true}));await a;await settle();
   assert.equal(c.starting.value,true);assert.equal(timeouts.size,0);assert.deepEqual(m.toasts,[]);assert.equal(newSignal.aborted,false);
   newer.resolve(dumpReply({started:true},'device-b'));await b;assert.equal(c.starting.value,false);assert.equal(timeouts.size,1);
  },{fetch:async(url,init)=>{if(pathOf(url).endsWith('/dump')){if(deviceOf(init)==='device-a'){oldSignal=init.signal;return old.promise;}newSignal=init.signal;return newer.promise;}return fixtureFetch(url,init);}});
 }
});

test('actual Dump switching cancels delayed start refresh and refuses requests during device selection',async()=>{
 const calls=[];await withDump(async({m,c,settle,timeouts,runTimeouts})=>{
  await c.run('bin');assert.equal(timeouts.size,1);calls.length=0;m.store.deviceSelecting=true;m.store.selectedDeviceKey='device-b';await settle();
  assert.equal(timeouts.size,0);await runTimeouts();assert.equal(calls.length,0);assert.deepEqual(c.status.value,{});assert.deepEqual(c.images.value,[]);
  m.store.deviceSelecting=false;await settle();assert.ok(calls.length>=3);assert.ok(calls.every(device=>device==='device-b'));
 },{fetch:async(url,init)=>{calls.push(deviceOf(init));return fixtureFetch(url,init);}});
});

test('actual Dump same-target refresh ordering rejects older success and older failure independently',async()=>{
 for(const fail of [false,true]){const oldStatus=deferred(),oldImages=deferred();let delay=false,statusSignal,imagesSignal;
  await withDump(async({c,settle})=>{
   delay=true;const s=c.refresh(),i=c.refreshImages();await settle();delay=false;await Promise.all([c.refresh(),c.refreshImages()]);
   assert.equal(statusSignal.aborted,true);assert.equal(imagesSignal.aborted,true);
   if(fail){oldStatus.reject(Error('older status'));oldImages.reject(Error('older images'));}
   else {oldStatus.resolve(dumpReply({state:'done',binName:'older.bin'}));oldImages.resolve(dumpReply({images:[{name:'older.dylib'}]}));}
   await Promise.all([s,i]);assert.equal(c.status.value.binName,'device-a.bin');assert.equal(c.images.value[0].name,'device-a.dylib');assert.equal(c.message.value,'');assert.equal(c.imagesError.value,'');
  },{fetch:async(url,init)=>{if(delay&&pathOf(url).endsWith('/dump/status')){statusSignal=init.signal;return oldStatus.promise;}if(delay&&pathOf(url).endsWith('/dump/images')){imagesSignal=init.signal;return oldImages.promise;}return fixtureFetch(url,init);}});
 }
});

test('actual Dump identity lookup aborts on device change and ignores late A health',async()=>{
 const old=deferred();let first=true,signal;const calls=[];await withDump(async({m,c,settle})=>{
  m.store.selectedDeviceKey='device-b';await settle();assert.equal(signal.aborted,true);
  old.resolve(Response.json({ok:true,apps:[{bundleId:'com.fixture',pid:101,processGeneration:'generation-a'}]}));await settle();
  assert.equal(c.status.value.ipaName,'device-b.zip');assert.ok(calls.filter(x=>x.path!=='/health').every(x=>x.device==='device-b'));
 },{fetch:async(url,init)=>{calls.push({path:pathOf(url),device:deviceOf(init)});if(first&&pathOf(url)==='/health'){first=false;signal=init.signal;return old.promise;}return fixtureFetch(url,init);}});
});

test('actual Dump unmount aborts identity/status/images/start and prevents late side effects',async()=>{
 for(const phase of ['identity','reads','start']){
  const pending=[],signals=[];let hold=phase!=='start';await withDump(async({c,m,unmount,settle,downloads,timeouts,intervals})=>{
   let task;if(phase==='start'){hold=true;task=c.run('bin');await settle();}
   unmount();assert.ok(signals.length>0);assert.ok(signals.every(signal=>signal.aborted));
   for(const {url,resolve} of pending)resolve(await fixtureFetch(url,{headers:{'X-IDH-Device':'device-a'}}));await task;await settle();
   assert.deepEqual(c.status.value,{});assert.deepEqual(c.images.value,[]);assert.equal(c.starting.value,false);assert.deepEqual(m.toasts,[]);assert.equal(timeouts.size,0);assert.equal(intervals.size,0);c.download('bin');assert.equal(downloads.length,0);
  },{fetch:async(url,init)=>{if(hold&&(phase==='identity'?pathOf(url)==='/health':phase==='reads'?pathOf(url)!=='/health':pathOf(url).endsWith('/dump'))){const d=deferred();pending.push({url,resolve:d.resolve});signals.push(init.signal);return d.promise;}return fixtureFetch(url,init);}});
 }
});

test('actual Dump invalidates changed physical owner and App, not label-only metadata',async()=>{
 const calls=[];await withDump(async({m,c,settle})=>{
  calls.length=0;m.store.devices[0].label='renamed';await settle();assert.equal(calls.length,0);
  m.store.devices[0].preferenceKey='replacement-physical';assert.deepEqual(c.status.value,{});await settle();assert.ok(calls.length>=3);
  m.store.chosenPkg='com.other';assert.deepEqual(c.status.value,{});assert.deepEqual(c.images.value,[]);await settle();assert.match(c.message.value,/无在线引擎/);
 },{fetch:async(url,init)=>{calls.push(url);return fixtureFetch(url,init);}});
});

test('actual Dump rejects missing/mismatched generation or pid response acknowledgments, no fallback artifacts',async()=>{
 for(const headers of [{},{'X-IDH-Process-Generation':'wrong','X-IDH-Process-Pid':'101'},{'X-IDH-Process-Generation':'generation-a','X-IDH-Process-Pid':'999'}]){
  await withDump(async({c,downloads})=>{assert.equal(c.state.value,'error');assert.match(c.message.value,/身份已变化/);assert.deepEqual(c.status.value,{});assert.deepEqual(c.images.value,[]);c.download('bin');assert.equal(downloads.length,0);},
  {fetch:async(url,init)=>pathOf(url)==='/health'?fixtureFetch(url,init):Response.json(pathOf(url).endsWith('/status')?{state:'done',binReady:true}:{images:[{name:'wrong.dylib'}]},{headers})});
 }
});

test('actual Dump stale-generation response removes every old artifact and requires a fresh health identity',async()=>{
 let stale=false,healths=0;await withDump(async({c,downloads})=>{
  assert.ok(c.images.value.length);stale=true;await c.refresh();assert.equal(c.state.value,'error');assert.deepEqual(c.status.value,{});assert.deepEqual(c.images.value,[]);c.download('bin');assert.equal(downloads.length,0);
  stale=false;await Promise.all([c.refresh(),c.refreshImages()]);assert.equal(c.state.value,'ready');assert.equal(healths,2);
 },{fetch:async(url,init)=>{if(pathOf(url)==='/health')healths++;return stale?Response.json({error:'stale_generation'},{status:409}):fixtureFetch(url,init);}});
});

test('actual Dump refuses offline, ambiguous, malformed or absent target before any tool request',async()=>{
 for(const apps of [[],[{bundleId:'com.fixture',pid:101}],[{bundleId:'com.fixture',pid:101,processGeneration:'a'},{bundleId:'com.fixture',pid:202,processGeneration:'b'}]]){
  const calls=[];await withDump(async({c})=>{assert.equal(c.state.value,'error');assert.deepEqual(c.status.value,{});assert.deepEqual(c.images.value,[]);assert.deepEqual(calls,['/health']);},{fetch:async(url)=>{calls.push(pathOf(url));return Response.json({ok:true,apps});}});
 }
 for(const options of [{noTarget:true},{selecting:true}]){let calls=0;await withDump(async({c})=>{assert.deepEqual(c.status.value,{});assert.equal(calls,0);},{...options,fetch:async()=>{calls++;return Response.json({});}});}
});

test('actual Dump renders native integer progress0..100 directly: 45%, 0%, no fractional compatibility guessing',async()=>{
 for(const progress of [45,0,100])await withDump(async({c})=>{assert.match(c.stateText.value,new RegExp(' · '+progress+'%$'));assert.doesNotMatch(c.stateText.value,/4500/);},{fetch:async(url,init)=>pathOf(url).endsWith('/dump/status')?dumpReply({state:'running',stage:'打包 IPA',progress}):fixtureFetch(url,init)});
 for(const progress of [-1,101,0.45,'45'])await withDump(async({c})=>{assert.equal(c.state.value,'error');assert.match(c.message.value,/响应不完整/);},{fetch:async(url,init)=>pathOf(url).endsWith('/dump/status')?dumpReply({state:'running',progress}):fixtureFetch(url,init)});
});

test('actual Dump malformed status/images never become ready downloads and retry recovers',async()=>{
 let bad=true;await withDump(async({c})=>{assert.equal(c.state.value,'error');assert.match(c.imagesError.value,/响应不完整/);bad=false;await Promise.all([c.refresh(),c.refreshImages()]);assert.equal(c.state.value,'ready');assert.equal(c.imagesError.value,'');},{fetch:async(url,init)=>bad&&pathOf(url)!=='/health'?dumpReply(pathOf(url).endsWith('/status')?{binReady:true}:{images:[{name:'duplicate'},{name:'duplicate'}]}):fixtureFetch(url,init)});
});
