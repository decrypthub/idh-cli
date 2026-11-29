import test from 'node:test';import assert from 'node:assert/strict';
import {withFiles,deferred,fixtureFetch,deviceOf,fixtureEntries,fileReply,fixtureSource} from './filesBehaviorHarness.mjs';
const route=url=>new URL(url,'http://fixture').pathname;
const isPreview=url=>route(url).endsWith('/files/preview');
const isList=url=>route(url).endsWith('/files');
const file=c=>c.entries.value.find(entry=>entry.type!=='dir');

const hasClass=(node,name)=>String(node.props.class||'').split(/\s+/).includes(name);
const renderedEntries=h=>h.nodes().filter(node=>hasClass(node,'fs-row')&&!hasClass(node,'fs-parent'));
const renderedCount=h=>h.text(h.nodes().find(node=>hasClass(node,'fs-list-stat')));
async function enterDirectoryFilter(h,value){const input=h.nodes().find(node=>node.type==='input'&&node.props['aria-label']==='筛选当前目录');assert.ok(input);input.props.onInput({target:{value}});await h.settle();}
const renderedListing=entries=>({rendered:true,fetch:async(url,init)=>isList(url)?fileReply({path:'Documents',entries}):fixtureFetch(url,init)});

test('rendered Files empty filter count describes zero matches and current-directory total',async()=>{
 const entries=[{name:'owned.txt',type:'file',size:20}];await withFiles(async h=>{
  assert.match(renderedCount(h),/^0 个目录 · 1 个文件/);const original=JSON.stringify(h.c.entries.value),requests=h.calls.length;
  await enterDirectoryFilter(h,'not-present');assert.equal(renderedEntries(h).length,0);assert.equal(h.c.filteredEntries.value.length,0);
  assert.match(h.text(h.nodes().find(node=>hasClass(node,'fs-state'))),/当前目录没有匹配项/);
  assert.match(renderedCount(h),/^匹配 0 项 \/ 当前目录总计 1 项/);assert.doesNotMatch(renderedCount(h),/0 个目录 · 1 个文件/);
  assert.equal(JSON.stringify(h.c.entries.value),original);assert.equal(h.calls.length,requests);
 },renderedListing(entries));
});
test('rendered Files partial filter count comes from the same filteredEntries as actual rows',async()=>{
 const entries=[{name:'Folder',type:'dir'},{name:'alpha.txt',type:'file',size:20},{name:'beta.txt',type:'file',size:30}];await withFiles(async h=>{
  const original=JSON.stringify(h.c.entries.value);await enterDirectoryFilter(h,'.txt');assert.equal(renderedEntries(h).length,2);assert.equal(h.c.filteredEntries.value.length,2);assert.match(renderedCount(h),/^匹配 2 项 \/ 当前目录总计 3 项/);
  await enterDirectoryFilter(h,'alpha');assert.equal(renderedEntries(h).length,1);assert.equal(h.c.filteredEntries.value.length,1);assert.match(renderedCount(h),/^匹配 1 项 \/ 当前目录总计 3 项/);assert.equal(JSON.stringify(h.c.entries.value),original);
 },renderedListing(entries));
});
test('rendered Files clearing the filter restores concise directory/file counts and original rows',async()=>{
 const entries=[{name:'Folder',type:'dir'},{name:'alpha.txt',type:'file',size:20},{name:'beta.txt',type:'file',size:30}];await withFiles(async h=>{
  assert.equal(renderedEntries(h).length,3);assert.match(renderedCount(h),/^1 个目录 · 2 个文件/);const original=JSON.stringify(h.c.entries.value),requests=h.calls.length;
  await enterDirectoryFilter(h,'absent');assert.match(renderedCount(h),/^匹配 0 项 \/ 当前目录总计 3 项/);
  await enterDirectoryFilter(h,'');assert.equal(renderedEntries(h).length,3);assert.match(renderedCount(h),/^1 个目录 · 2 个文件/);assert.doesNotMatch(renderedCount(h),/匹配|总计/);assert.equal(JSON.stringify(h.c.entries.value),original);assert.equal(h.calls.length,requests);
 },renderedListing(entries));
});

test('actual parent lifetime + real chooseDevice rejects A preview after same-bundle B with hanging directory, no remount',async()=>{
 const old=deferred(),b=deferred();let signal;await withFiles(async({m,c,settle,downloads,lifecycle})=>{
  const pending=c.openEntry(file(c));await settle();await m.chooseDevice('device-b');await settle();
  old.resolve(fileReply({ok:true,text:'SECRET_FROM_DEVICE_A',format:'text',size:20}));await pending;await settle();c.downloadPreview();
  assert.equal(m.store.selectedDeviceKey,'device-b');assert.equal(m.store.chosenPkg,'com.fixture');assert.equal(c.state.value,'loading');
  assert.equal(c.preview.value,null,'old A preview must not revive while B directory hangs');assert.equal(downloads.length,0);assert.equal(signal.aborted,true);
  assert.deepEqual(lifecycle(),{setupCount:1,unmountCount:0});b.resolve(fileReply({path:'',entries:fixtureEntries('device-b')},'device-b'));await settle();
 },{fetch:async(url,init)=>{if(isPreview(url)){signal=init.signal;return old.promise;}if(isList(url)&&deviceOf(init)==='device-b')return b.promise;return fixtureFetch(url,init);}});
});

test('actual Files directory request start invalidates preview immediately, including directory error',async()=>{
 for(const fail of [false,true]){const old=deferred(),directory=deferred();let hold=false,signal;
  await withFiles(async({c,settle,downloads})=>{
   const pending=c.openEntry(file(c));await settle();hold=true;const listing=c.load('Documents');assert.equal(c.preview.value,null);
   old.resolve(fileReply({ok:true,text:'OLD_DIRECTORY_SECRET',format:'text'}));await pending;assert.equal(signal.aborted,true);assert.equal(c.preview.value,null);c.downloadPreview();assert.equal(downloads.length,0);
   directory.resolve(fail?Response.json({error:'directory_denied'},{status:403}):fileReply({path:'Documents',entries:[]}));await listing;assert.equal(c.preview.value,null);assert.equal(c.state.value,fail?'error':'ready');
  },{fetch:async(url,init)=>{if(isPreview(url)){signal=init.signal;return old.promise;}if(isList(url)&&hold)return directory.promise;return fixtureFetch(url,init);}});
 }
});

test('actual Files same-device App change invalidates late preview success and old error before new listing completes',async()=>{
 for(const fail of [false,true]){const old=deferred(),other=deferred();let signal;await withFiles(async({m,c,settle,lifecycle,downloads})=>{
  const pending=c.openEntry(file(c));await settle();m.choosePackage('com.other');assert.equal(c.preview.value,null);await settle();
  if(fail)old.reject(Error('OLD_APP_READ_FAILURE'));else old.resolve(fileReply({text:'OLD_APP_SECRET',format:'text'}));await pending;await settle();
  assert.equal(m.store.chosenPkg,'com.other');assert.equal(c.preview.value,null);assert.equal(c.state.value,'loading');assert.equal(signal.aborted,true);c.downloadPreview();assert.equal(downloads.length,0);assert.deepEqual(lifecycle(),{setupCount:1,unmountCount:0});
  other.resolve(fileReply({path:'',entries:[]},'device-a','com.other'));await settle();
 },{fetch:async(url,init)=>{if(isPreview(url)){signal=init.signal;return old.promise;}if(isList(url)&&url.includes('com.other'))return other.promise;return fixtureFetch(url,init);}});}
});

test('actual Files old A read errors cannot replace failed B directory, nor revive after no App is selected',async()=>{
 for(const noApp of [false,true]){const old=deferred();await withFiles(async({m,c,settle,downloads})=>{
  const pending=c.openEntry(file(c));await settle();if(noApp)m.store.chosenPkg='';else await m.chooseDevice('device-b');await settle();
  old.reject(Error('OLD_A_SECRET_ERROR'));await pending;await settle();assert.equal(c.preview.value,null);assert.equal(c.state.value,noApp?'idle':'error');
  if(!noApp)assert.match(c.message.value,/B_DIRECTORY_FAILURE/);c.downloadPreview();assert.equal(downloads.length,0);
 },{fetch:async(url,init)=>isPreview(url)?old.promise:isList(url)&&deviceOf(init)==='device-b'?Response.json({error:'B_DIRECTORY_FAILURE'},{status:503}):fixtureFetch(url,init)});}
});

test('actual Files A-B-A uses epochs, rejects original A success and error despite equal final names',async()=>{
 for(const fail of [false,true]){const old=deferred();let first=true;await withFiles(async({m,c,settle})=>{
  const pending=c.openEntry(file(c));await settle();await m.chooseDevice('device-b');await settle();await m.chooseDevice('device-a');await settle();
  await c.openEntry(file(c));assert.equal(c.preview.value.text,'CONTENTS_FROM_device-a');
  if(fail)old.reject(Error('OBSOLETE_A'));else old.resolve(fileReply({text:'OBSOLETE_A',format:'text'}));await pending;assert.equal(c.preview.value.text,'CONTENTS_FROM_device-a');assert.equal(c.preview.value.error,undefined);
 },{fetch:async(url,init)=>{if(isPreview(url)&&first){first=false;return old.promise;}return fixtureFetch(url,init);}});}
});

test('actual Files list late success/error/finally cannot alter newer target loading or errors',async()=>{
 for(const fail of [false,true]){const a=deferred(),b=deferred();let aSignal,bSignal;await withFiles(async({m,c,settle})=>{
  await m.chooseDevice('device-b');await settle();assert.equal(aSignal.aborted,true);assert.equal(c.state.value,'loading');
  if(fail)a.reject(Error('OLD_A_LIST_ERROR'));else a.resolve(fileReply({path:'OLD_A_PATH',entries:fixtureEntries('device-a')}));await settle();
  assert.equal(c.state.value,'loading');assert.deepEqual(c.entries.value,[]);assert.equal(c.message.value,'');assert.equal(bSignal.aborted,false);
  b.resolve(fileReply({error:'B_LIST_ERROR'},'device-b'));await settle();assert.equal(c.state.value,'error');assert.equal(c.message.value,'B_LIST_ERROR');assert.deepEqual(c.entries.value,[]);
 },{fetch:async(url,init)=>{if(isList(url)){if(deviceOf(init)==='device-a'){aSignal=init.signal;return a.promise;}bSignal=init.signal;return b.promise;}return fixtureFetch(url,init);}});}
});

test('actual Files explicit device/App/path survives mutable API default for preview and full download',async()=>{
 await withFiles(async({m,c,settle,downloads,copied,calls})=>{
  await m.chooseDevice('device-b');await settle();await c.load('Documents');m.setDeviceContext('device-c');await c.openEntry(file(c));
  assert.equal(c.preview.value.text,'CONTENTS_FROM_device-b');assert.equal(c.canDownload.value,true);c.downloadPreview();c.copyPreview();await settle();
  assert.equal(downloads.length,1);const url=new URL(downloads[0].href,'http://fixture');assert.equal(url.pathname,'/api/apps/com.fixture/tools/files/download');assert.equal(url.searchParams.get('__idhDevice'),'device-b');assert.equal(url.searchParams.get('path'),'Documents/B-only.txt');assert.equal(url.searchParams.get('processGeneration'),'generation-b');
  assert.deepEqual(copied,['CONTENTS_FROM_device-b']);assert.ok(m.toasts.some(t=>t.text==='已发起下载 B-only.txt'));assert.ok(!m.toasts.some(t=>t.text.startsWith('已下载')));
  const previewCall=calls.findLast(call=>isPreview(call.url));assert.equal(previewCall.device,'device-b');assert.equal(previewCall.url.searchParams.get('path'),'Documents/B-only.txt');
 });
});

test('actual Files retains folders, parent navigation, filtering, numeric sorting, text/hex and truncated full download',async()=>{
 await withFiles(async({c,settle,downloads,copied})=>{
  assert.equal(c.filteredEntries.value[0].type,'dir');assert.deepEqual(c.filteredEntries.value.slice(1).map(x=>x.name),['file2.txt','file10.txt']);
  c.filter.value='10';assert.deepEqual(c.filteredEntries.value.map(x=>x.name),['file10.txt']);c.filter.value='';c.toggleSort('size');assert.equal(c.filteredEntries.value[1].name,'file2.txt');c.toggleSort('size');assert.equal(c.filteredEntries.value[1].name,'file10.txt');
  await c.openEntry(c.entries.value.find(e=>e.type==='dir'));await settle();assert.equal(c.path.value,'Documents');assert.equal(c.pathInput.value,'Documents');assert.equal(c.parentPath.value,'/');
  await c.openEntry(c.entries.value.find(e=>e.name==='file10.txt'));assert.equal(c.preview.value.format,'hex');assert.equal(c.preview.value.truncated,true);assert.equal(c.preview.value.size,100000);assert.match(c.preview.value.message,/完整内容请下载/);
  c.downloadPreview();c.copyPreview();await settle();assert.equal(new URL(downloads[0].href,'http://fixture').searchParams.get('path'),'Documents/file10.txt');assert.deepEqual(copied,['00000000  41 42']);
  c.goUp();await settle();assert.equal(c.path.value,'/');c.pathInput.value=' Library ';c.submitPath();await settle();assert.equal(c.path.value,'Library');
 },{fetch:async(url,init)=>isList(url)?fileReply({path:new URL(url,'http://fixture').searchParams.get('path')||'',entries:[{name:'file10.txt',type:'file',size:2},{name:'Documents',type:'dir'},{name:'file2.txt',type:'file',size:20}]}):isPreview(url)?fileReply({text:'00000000  41 42',format:'hex',size:100000,truncated:true}):fixtureFetch(url,init)});
});

test('actual Files same-target newer preview aborts/rejects old success and failure without clearing new result',async()=>{
 for(const fail of [false,true]){const old=deferred();let first=true,signal;await withFiles(async({c,settle})=>{
  const pending=c.openEntry(file(c));await settle();await c.openEntry(file(c));assert.equal(signal.aborted,true);assert.equal(c.preview.value.text,'CONTENTS_FROM_device-a');
  if(fail)old.reject(Error('OLD_SAME_TARGET_ERROR'));else old.resolve(fileReply({text:'OLD_SAME_TARGET_SECRET'}));await pending;assert.equal(c.preview.value.text,'CONTENTS_FROM_device-a');assert.equal(c.preview.value.loading,undefined);
 },{fetch:async(url,init)=>{if(isPreview(url)&&first){first=false;signal=init.signal;return old.promise;}return fixtureFetch(url,init);}});}
});

test('actual Files same-target newer directory aborts/rejects old success and failure',async()=>{
 for(const fail of [false,true]){const old=deferred();let hold=false,signal;await withFiles(async({c,settle})=>{
  hold=true;const pending=c.load('OLD');await settle();hold=false;await c.load('NEW');assert.equal(signal.aborted,true);
  if(fail)old.reject(Error('OLD_DIRECTORY_ERROR'));else old.resolve(fileReply({path:'OLD',entries:[{name:'old',type:'file'}]}));await pending;
  assert.equal(c.path.value,'NEW');assert.equal(c.state.value,'ready');assert.equal(c.message.value,'');assert.equal(c.entries.value[0].name,'A-only-secret.txt');
 },{fetch:async(url,init)=>{if(hold&&isList(url)){signal=init.signal;return old.promise;}return fixtureFetch(url,init);}});}
});

test('actual Files leaving production parent or unmounting aborts all in-flight work and suppresses old side effects',async()=>{
 for(const phase of ['preview-leave','preview-unmount','listing-unmount']){const old=deferred();let hold=phase==='listing-unmount',signal;await withFiles(async({m,c,settle,unmount,lifecycle,downloads})=>{
  let pending;if(phase.startsWith('preview')){hold=true;pending=c.openEntry(file(c));await settle();}
  if(phase==='preview-leave'){m.store.view='cc';assert.equal(signal.aborted,true);await settle();assert.deepEqual(lifecycle(),{setupCount:1,unmountCount:1});}else unmount();
  assert.equal(signal.aborted,true);old.resolve(fileReply(phase==='listing-unmount'?{path:'OLD',entries:fixtureEntries('device-a')}:{text:'SECRET_AFTER_LEAVE'}));await pending;await settle();
  assert.equal(c.preview.value,null);assert.deepEqual(c.entries.value,[]);c.downloadPreview();assert.equal(downloads.length,0);assert.deepEqual(m.toasts,[]);
 },{fetch:async(url,init)=>{if(hold&&(phase==='listing-unmount'?isList(url):isPreview(url))){signal=init.signal;return old.promise;}return fixtureFetch(url,init);}});}
});

test('actual Files selecting/no device/no App suppresses reads, and changed physical owner invalidates but labels do not',async()=>{
 for(const options of [{noTarget:true},{noDevice:true},{selecting:true}])await withFiles(async({c,calls})=>{assert.equal(calls.length,0);assert.equal(c.preview.value,null);assert.deepEqual(c.entries.value,[]);},options);
 await withFiles(async({m,c,calls,settle})=>{
  calls.length=0;m.store.devices[0].label='rename';await settle();assert.equal(calls.length,0);
  await c.openEntry(file(c));m.store.devices[0].preferenceKey='replacement-phone';assert.equal(c.preview.value,null);await settle();assert.ok(calls.some(call=>isList(call.url)));
  calls.length=0;m.store.deviceSelecting=true;assert.equal(c.preview.value,null);await settle();assert.equal(calls.length,0);m.store.deviceSelecting=false;await settle();assert.ok(calls.some(call=>isList(call.url)));
 });
});

test('actual Files stale entry cannot open after directory replacement; failed preview cannot download or copy, retry recovers',async()=>{
 let fail=true;await withFiles(async({c,settle,downloads,copied})=>{
  const old=file(c);await c.load('Documents');await c.openEntry(old);assert.equal(c.preview.value,null);
  await c.openEntry(file(c));assert.equal(c.preview.value.error,true);assert.equal(c.canDownload.value,false);c.downloadPreview();c.copyPreview();await settle();assert.deepEqual(downloads,[]);assert.deepEqual(copied,[]);
  fail=false;await c.openEntry(file(c));assert.equal(c.canDownload.value,true);assert.equal(c.preview.value.error,undefined);
 },{fetch:async(url,init)=>isPreview(url)&&fail?Response.json({error:'preview_denied'},{status:403}):fixtureFetch(url,init)});
});

test('actual Files preview-to-download keeps original generation through process restart/PID reuse; refresh binds only a fresh identity',async()=>{
 let generation='generation-a';const calls=[];
 const sourceReply=body=>Response.json(body,{headers:{'X-IDH-Process-Generation':generation,'X-IDH-Process-Pid':'101'}});
 await withFiles(async({m,c,downloads,settle})=>{
  await c.openEntry(file(c));assert.equal(c.preview.value.source.processGeneration,'generation-a');generation='restarted-a';
  c.downloadPreview();const original=new URL(downloads[0].href,'http://fixture');assert.equal(original.searchParams.get('processGeneration'),'generation-a');assert.equal(original.searchParams.get('__idhDevice'),'device-a');
  // Native/CLI must reject this stale G; the UI must never silently replace it with the new live generation.
  await c.openEntry(file(c));assert.equal(c.preview.value.error,true);assert.equal(c.preview.value.text,undefined);assert.equal(c.canDownload.value,false);c.downloadPreview();assert.equal(downloads.length,1);
  await c.load('Documents');await c.openEntry(file(c));c.downloadPreview();const fresh=new URL(downloads[1].href,'http://fixture');assert.equal(fresh.searchParams.get('processGeneration'),'restarted-a');
  const previewCalls=calls.filter(call=>call.path.endsWith('/files/preview'));assert.deepEqual(previewCalls.map(call=>call.generation),['generation-a','generation-a','restarted-a']);
 },{fetch:async(url,init)=>{const u=new URL(url,'http://fixture');calls.push({path:u.pathname,generation:u.searchParams.get('processGeneration')});if(u.pathname==='/health')return Response.json({ok:true,service:'idhjd',apps:[{bundleId:'com.fixture',pid:101,processGeneration:generation}]});if(isList(url))return sourceReply({path:u.searchParams.get('path')||'',entries:fixtureEntries('device-a')});if(isPreview(url))return u.searchParams.get('processGeneration')===generation?sourceReply({text:'SAME_PROCESS_SOURCE',format:'text'}):Response.json({error:'stale_generation'},{status:409});return fixtureFetch(url,init);}});
});

test('actual Files health lookup is pinned and aborted before an old identity can launch a different-device list',async()=>{
 const old=deferred();let first=true,signal;await withFiles(async({m,c,settle,calls})=>{
  await m.chooseDevice('device-b');await settle();old.resolve(Response.json({ok:true,service:'idhjd',apps:[{bundleId:'com.fixture',pid:101,processGeneration:'generation-a'}]}));await settle();
  assert.equal(signal.aborted,true);assert.equal(c.state.value,'ready');assert.equal(c.entries.value[0].name,'B-only.txt');assert.ok(calls.filter(call=>isList(call.url)).every(call=>call.device==='device-b'));
 },{fetch:async(url,init)=>{if(route(url)==='/health'&&first){first=false;signal=init.signal;return old.promise;}return fixtureFetch(url,init);}});
});

test('actual Files refuses missing, offline, multiple or malformed process identity before reading directory bytes',async()=>{
 for(const apps of [[],[{bundleId:'com.fixture',pid:101,processGeneration:'a'},{bundleId:'com.fixture',pid:202,processGeneration:'b'}],[{bundleId:'com.fixture',pid:101,processGeneration:true}]])await withFiles(async({c,calls})=>{
  assert.equal(c.state.value,'error');assert.deepEqual(c.entries.value,[]);assert.equal(c.preview.value,null);assert.ok(calls.every(call=>call.url.pathname==='/health'));
 },{fetch:async()=>Response.json({ok:true,service:'idhjd',apps})});
});

test('actual Files missing/wrong actual source headers fail as errors, not empty successful directories or downloadable previews',async()=>{
 for(const headers of [{},{'X-IDH-Process-Generation':'wrong','X-IDH-Process-Pid':'101'},{'X-IDH-Process-Generation':'generation-a','X-IDH-Process-Pid':'202'}])await withFiles(async({c,downloads})=>{
  assert.equal(c.state.value,'error');assert.match(c.message.value,/身份已变化/);assert.deepEqual(c.entries.value,[]);assert.equal(c.preview.value,null);c.downloadPreview();assert.equal(downloads.length,0);
 },{fetch:async(url,init)=>isList(url)?Response.json({path:'',entries:fixtureEntries('device-a')},{headers}):fixtureFetch(url,init)});
 await withFiles(async({c,downloads})=>{await c.openEntry(file(c));assert.equal(c.preview.value.error,true);assert.equal(c.preview.value.text,undefined);assert.equal(c.canDownload.value,false);c.downloadPreview();assert.equal(downloads.length,0);},
 {fetch:async(url,init)=>isPreview(url)?fileReply({text:'WRONG_PROCESS_BYTES'},'device-b'):fixtureFetch(url,init)});
});
