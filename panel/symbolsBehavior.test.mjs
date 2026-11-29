import test from 'node:test';import assert from 'node:assert/strict';
import {withSymbols,fixtureFetch,fixtureImages,symbolReply,deferred} from './symbolsBehaviorHarness.mjs';

test('actual symbol panel selects main image and uses native img + string-array protocol with pinned target',async()=>{
  const calls=[];await withSymbols(async({c})=>{
    assert.equal(c.selected.value,1);assert.deepEqual(c.symbols.value,['_CCCrypt','_SSL_read']);assert.equal(c.total.value,2);
    c.imageFilter.value='FRAME';assert.deepEqual(c.visibleImages.value.map(x=>x.idx),[7]);
    c.query.value='SSL';assert.equal(c.hasUnappliedQuery.value,true);await c.loadSymbols();assert.deepEqual(c.symbols.value,['_SSL_read']);assert.equal(c.appliedQuery.value,'SSL');
    const symbolCalls=calls.filter(x=>x.url.pathname.endsWith('/symbols'));assert.ok(symbolCalls.length>=2);
    for(const call of symbolCalls){assert.equal(call.url.searchParams.get('img'),'1');assert.equal(call.url.searchParams.has('image'),false);assert.equal(call.url.searchParams.get('limit'),'500');assert.equal(call.device,'device-a');}
  },{fetch:async(url,init)=>{calls.push({url:new URL(url,'http://fixture'),device:new Headers(init.headers).get('X-IDH-Device')});return fixtureFetch(url,init);}});
});

test('actual symbol image selection cancels old request and rejects late success',async()=>{
  const old=deferred();let oldSignal;await withSymbols(async({c})=>{
    const pending=c.selectImage(fixtureImages[1]);await c.selectImage(fixtureImages[0]);assert.equal(oldSignal.aborted,true);
    old.resolve(Response.json(symbolReply(7)));await pending;assert.equal(c.selected.value,1);assert.deepEqual(c.symbols.value,['_CCCrypt','_SSL_read']);assert.equal(c.symbolsLoading.value,false);
  },{fetch:async(url,init)=>{const u=new URL(url,'http://fixture');if(u.pathname.endsWith('/symbols')&&u.searchParams.get('img')==='7'){oldSignal=init.signal;return old.promise;}return fixtureFetch(url,init);}});
});

test('actual symbol queries ignore late failure after a newer successful search',async()=>{
  const old=deferred();await withSymbols(async({c})=>{
    c.query.value='SSL';const pending=c.loadSymbols();c.query.value='CC';await c.loadSymbols();old.reject(Error('old failure'));await pending;
    assert.equal(c.appliedQuery.value,'CC');assert.deepEqual(c.symbols.value,['_CCCrypt']);assert.equal(c.symbolsError.value,'');assert.equal(c.symbolsLoading.value,false);
  },{fetch:async(url,init)=>new URL(url,'http://fixture').searchParams.get('q')==='SSL'?old.promise:fixtureFetch(url,init)});
});

test('actual symbol image list rejects A-B-A late success and error, with caller abort',async()=>{
  for(const fail of [false,true]){const old=deferred();let first=true,signal;await withSymbols(async({m,c,settle})=>{
    m.store.selectedDeviceKey='device-b';await settle();m.store.selectedDeviceKey='device-a';await settle();assert.equal(signal.aborted,true);
    if(fail)old.reject(Error('old A error'));else old.resolve(Response.json({images:[{idx:9,name:'OLD-A',imports:1}]}));await settle();
    assert.equal(c.selected.value,1);assert.deepEqual(c.symbols.value,['_CCCrypt','_SSL_read']);assert.equal(c.imagesError.value,'');assert.equal(c.imagesLoading.value,false);
  },{fetch:async(url,init)=>{if(first&&url.endsWith('/symbols/images')){first=false;signal=init.signal;return old.promise;}return fixtureFetch(url,init);}});}
});

test('actual symbol view stops requests while selecting a device and reloads only stable target',async()=>{
  const calls=[];await withSymbols(async({m,c,settle})=>{
    calls.length=0;m.store.deviceSelecting=true;m.store.selectedDeviceKey='device-b';await settle();assert.equal(calls.length,0);assert.deepEqual(c.images.value,[]);
    m.store.deviceSelecting=false;await settle();assert.ok(calls.length>=2);assert.ok(calls.every(x=>x==='device-b'));
  },{fetch:async(url,init)=>{calls.push(new Headers(init.headers).get('X-IDH-Device'));return fixtureFetch(url,init);}});
});

test('actual symbol panel unmount aborts pending request and prevents late mutation',async()=>{
  const old=deferred();let signal;await withSymbols(async({c,unmount,settle})=>{
    const pending=c.selectImage(fixtureImages[1]);unmount();assert.equal(signal.aborted,true);old.resolve(Response.json(symbolReply(7)));await pending;await settle();assert.deepEqual(c.symbols.value,[]);assert.equal(c.symbolsError.value,'');
  },{fetch:async(url,init)=>{if(new URL(url,'http://fixture').searchParams.get('img')==='7'){signal=init.signal;return old.promise;}return fixtureFetch(url,init);}});
});

test('actual symbol response checks module identity before showing names',async()=>{
  await withSymbols(async({c})=>{assert.match(c.symbolsError.value,/模块已变化/);assert.deepEqual(c.symbols.value,[]);},
    {fetch:async(url,init)=>url.includes('/symbols?')?Response.json({...symbolReply(1),name:'Different generation image'}):fixtureFetch(url,init)});
});

test('actual symbol module errors remain visible and retry recovers',async()=>{
  let fail=true;await withSymbols(async({c})=>{
    assert.match(c.imagesError.value,/process_not_online/);assert.deepEqual(c.images.value,[]);fail=false;await c.refreshImages();assert.equal(c.imagesError.value,'');assert.equal(c.selected.value,1);assert.equal(c.symbols.value.length,2);
  },{fetch:async(url,init)=>fail?Response.json({error:'process_not_online'},{status:503}):fixtureFetch(url,init)});
});

test('actual symbol panel rejects malformed names/counts rather than inventing addresses or empty success',async()=>{
  for(const changed of [{symbols:[{name:'not native shape'}]},{shown:9},{total:-1}])await withSymbols(async({c})=>{assert.match(c.symbolsError.value,/响应不完整/);assert.deepEqual(c.symbols.value,[]);},
    {fetch:async(url,init)=>url.includes('/symbols?')?Response.json({...symbolReply(1),...changed}):fixtureFetch(url,init)});
});

test('actual symbol list rejects duplicate/invalid module indexes and supports image index0',async()=>{
  for(const images of [[...fixtureImages,fixtureImages[0]],[{idx:-1,name:'bad',imports:1}]])await withSymbols(async({c})=>{assert.match(c.imagesError.value,/响应不完整/);assert.equal(c.selected.value,null);},{fetch:async()=>Response.json({images})});
  await withSymbols(async({c})=>{assert.equal(c.selected.value,0);assert.deepEqual(c.symbols.value,['_zero']);},{fetch:async(url)=>Response.json(url.endsWith('/images')?{images:[{idx:0,name:'Zero',imports:1}]}:{idx:0,name:'Zero',shown:1,total:1,symbols:['_zero']})});
});

test('actual empty module list and no target do not issue bogus symbol requests',async()=>{
  const calls=[];await withSymbols(async({c})=>{assert.equal(c.selected.value,null);assert.deepEqual(c.symbols.value,[]);assert.equal(c.imagesError.value,'');assert.equal(calls.length,1);},{fetch:async(url)=>{calls.push(url);return Response.json({images:[]});}});
  calls.length=0;await withSymbols(async({c})=>{assert.deepEqual(c.images.value,[]);assert.equal(calls.length,0);},{noTarget:true,fetch:async(url)=>{calls.push(url);return fixtureFetch(url);}});
});
