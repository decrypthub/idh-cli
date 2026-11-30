import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild-wasm';
const panel = path.dirname(fileURLToPath(import.meta.url));
const temporary = await mkdtemp(path.join(os.tmpdir(), 'idh-display-store-'));
const output = path.join(temporary, 'store.mjs');
await esbuild.build({ entryPoints: [path.join(panel, 'src/store.ts')], outfile: output, bundle: true, format: 'esm', platform: 'node',
  alias: { vue: path.join(panel, 'node_modules/vue/dist/vue.runtime.esm-bundler.js') },
  define: { __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false' }, logLevel: 'silent' });
let instance = 0;
async function withStore(action) {
  const storage = globalThis.localStorage, fetch = globalThis.fetch, values = new Map();
  globalThis.localStorage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)) };
  try { await action(await import(pathToFileURL(output) + '?case=' + (++instance))); }
  finally { if (storage === undefined) delete globalThis.localStorage; else globalThis.localStorage = storage; globalThis.fetch = fetch; }
}
test('actual store switches same-bundle hidden rules synchronously without leaking', async () => {
  await withStore(async m => { m.store.selectedDeviceKey = 'a'; m.store.chosenPkg = 'com.fixture';
    assert.equal(m.setHidden('algo:digest:MD5', false), true); m.store.selectedDeviceKey = 'b'; assert.deepEqual([...m.hiddenHooks], []);
    m.store.selectedDeviceKey = 'a'; assert.deepEqual([...m.hiddenHooks], ['algo:digest:MD5']);
  });
});
test('actual store ignores v1 storage events and exports no v1 import operation', async () => {
  const previousWindow=globalThis.window, listeners=new Map();
  globalThis.window={addEventListener:(name,fn)=>listeners.set(name,fn)};
  try { await withStore(async m=>{
    m.store.selectedDeviceKey='owned-a';m.store.chosenPkg='com.fixture';
    assert.equal('importLegacyHidden' in m,false);assert.equal('legacyKeys' in m.hiddenPreference,false);
    const read=localStorage.getItem,reads=[];localStorage.getItem=key=>{reads.push(key);return read(key);};
    const ignored='idh.panel.hidden-hooks.v1:com.fixture';localStorage.setItem(ignored,'["v1-only"]');listeners.get('storage')({key:ignored});
    assert.deepEqual(reads,[]);assert.deepEqual([...m.hiddenHooks],[]);
    const current='idh.panel.hidden-hooks.v2:'+encodeURIComponent('owned-a')+':com.fixture';
    localStorage.setItem(current,JSON.stringify({schemaVersion:2,deviceId:'owned-a',bundleId:'com.fixture',keys:['current-only']}));listeners.get('storage')({key:current});
    assert.deepEqual([...m.hiddenHooks],['current-only']);assert.ok(!reads.includes(ignored));
    assert.equal(read(ignored),'["v1-only"]');
  }); } finally {if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow;}
});
test('an unbound window uses exact reply.selected while an existing window keeps its target', async () => {
  await withStore(async m=>{
    const current='http://owned:8088/api/device',other='http://owned:8089/api/device';
    globalThis.fetch=async path=>Response.json(path==='/api/devices'?{selected:current,devices:[{id:other,address:other,kind:'device',selected:true,online:true},{id:current,address:current,kind:'device',selected:false,online:true}]}:path==='/health'?{ok:true,service:'idhjd',apps:[]}:{ok:true,apps:[],recorded:[]});
    await m.refreshDevices();assert.equal(m.store.selectedDeviceKey,current);
    globalThis.fetch=async()=>Response.json({selected:other,devices:[{id:other,address:other,kind:'device',selected:true,online:true},{id:current,address:current,kind:'device',selected:false,online:true}]});
    await m.refreshDevices();assert.equal(m.store.selectedDeviceKey,current,'another window must not replace the explicitly bound target');
  });
  await withStore(async m=>{
    const current='http://owned:8088/api/device';globalThis.fetch=async()=>Response.json({selected:'http://owned:8088/api/mcp',devices:[{id:current,address:current,kind:'device',selected:true,online:true}]});
    await m.refreshDevices();assert.equal(m.store.selectedDeviceKey,'','an unregistered former JB id is not converted or rebound');
  });
});
test('actual refreshApps rejects both successful and failed late A responses after A-B-A', async () => {
  for (const fail of [false, true]) await withStore(async m => {
    let first = true, resolveOld, rejectOld, target = 'a';
    const old = new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    globalThis.fetch = async (path, init) => {
      if (path === '/api/devices') { target = JSON.parse(init.body).id; return Response.json({}); }
      if (path === '/health') return Response.json({ ok: true, service: 'idhjd', apps: [] });
      if (path === '/api/apps') {
        if (first) { first = false; return old; }
        return Response.json({ ok: true, apps: [{ bundleId: 'com.fixture', name: 'FRESH-' + target }], scope: [], recorded: [] });
      }
      return Response.json({ ok: true });
    };
    m.store.selectedDeviceKey = 'a'; const pending = m.refreshApps();
    await m.chooseDevice('b'); await m.chooseDevice('a');
    if (fail) rejectOld(Error('old failure')); else resolveOld(Response.json({ apps: [{ bundleId: 'com.fixture', name: 'OLD-a' }] }));
    await pending; assert.equal(m.store.apps[0].name, 'FRESH-a'); assert.equal(m.store.appsFailed, false);
  });
});

test('actual App catalog preserves an explicit recorded-only deep link, reinstall and failed-read state', async () => {
  const oldLocation = globalThis.location;
  globalThis.location = { hash: '#app=com.gone', pathname: '/', search: '' };
  try {
    await withStore(async m => {
      let reinstalled = false, failed = false;
      globalThis.fetch = async path => {
        if (String(path).startsWith('/api/apps') && !String(path).includes('/events')) {
          if (failed) throw Error('device read failed');
          return Response.json({ ok: true, apps: [{ bundleId: 'com.live', name: 'Live' },
            ...(reinstalled ? [{ bundleId: 'com.gone', name: 'Reinstalled' }] : [])],
            scope: [], recorded: [{ bundleId: 'com.live', count: 2 }, { bundleId: 'com.gone', count: 210 }] });
        }
        return Response.json({ ok: true, events: [], apps: [] });
      };
      m.store.selectedDeviceKey = 'owned-device';
      await m.refreshApps();
      assert.equal(m.store.chosenPkg, 'com.gone');
      assert.equal(m.store.apps.find(a => a.bundleId === 'com.gone').historyOnly, true);
      reinstalled = true; await m.refreshApps();
      assert.equal(m.store.chosenPkg, 'com.gone');
      assert.equal(m.store.apps.find(a => a.bundleId === 'com.gone').name, 'Reinstalled');
      assert.equal(m.store.apps.find(a => a.bundleId === 'com.gone').historyOnly, false);
      failed = true; await m.refreshApps();
      assert.equal(m.store.appsFailed, true);
      assert.equal(m.store.chosenPkg, 'com.gone');
      assert.equal(m.store.apps.length, 2);
    });
  } finally {
    if (oldLocation === undefined) delete globalThis.location; else globalThis.location = oldLocation;
  }
});

test('actual USB preference owner survives a changed route but not a different USB identity', async () => {
  await withStore(async m => {
    m.store.devices = [{ key:'old-port', id:'old-port', address:'old-port', label:'phone', online:true, selected:true, preferenceKey:'usb:one' }];
    m.store.selectedDeviceKey='old-port';m.store.chosenPkg='com.fixture';m.setHidden('algo:digest:MD5',false);
    m.store.devices=[{key:'new-port',id:'new-port',address:'new-port',label:'same phone',online:true,selected:true,preferenceKey:'usb:one'}];
    m.store.selectedDeviceKey='new-port';assert.deepEqual([...m.hiddenHooks],['algo:digest:MD5']);
    m.store.devices=[{key:'new-port',id:'new-port',address:'new-port',label:'another phone',online:true,selected:true,preferenceKey:'usb:two'}];
    assert.deepEqual([...m.hiddenHooks],[]);
  });
});
test('actual device refresh late success/failure cannot undo saved names', async () => {
  for (const fail of [false,true]) await withStore(async m => {
    let resolveOld,rejectOld;
    const old=new Promise((resolve,reject)=>{resolveOld=resolve;rejectOld=reject;});
    const record=name=>({devices:[{id:'a',address:'http://a',kind:'device',online:true,selected:true,connectionName:name,displayName:name,identitySource:'connection',preferenceKey:'spoof-other'}]});
    globalThis.fetch=async(path,init)=>init?.method==='POST'?Response.json(record('saved name')):old;
    m.store.selectedDeviceKey='a';const read=m.refreshDevices();await m.renameDeviceById('a','saved name');
    if(fail)rejectOld(Error('late'));else resolveOld(Response.json(record('old name')));
    await read;assert.equal(m.store.devices[0].label,'saved name');assert.equal(m.store.devicesFailed,false);assert.equal(m.store.devices[0].preferenceKey,'a');
  });
});

test('actual connection-rule confirmation is bound to its original target generation and failure state', async () => {
  await withStore(async m => {
    const app='com.fixture',old='idh.panel.hidden-hooks.v2:'+encodeURIComponent('a')+':'+app;
    const original=JSON.stringify({schemaVersion:2,deviceId:'a',bundleId:app,keys:['algo:digest:MD5']});
    localStorage.setItem(old,original);
    m.store.devices=[{key:'a',id:'a',address:'a',label:'phone',online:true,selected:true,preferenceKey:'usb:one'}];
    m.store.selectedDeviceKey='a';m.store.chosenPkg=app;
    const stale=m.captureConnectionMigration();assert.equal(stale.keys.length,1);
    m.store.selectedDeviceKey='b';m.store.selectedDeviceKey='a';
    assert.equal(m.importConnectionHidden(stale),false);assert.deepEqual([...m.hiddenHooks],[]);
    let fresh=m.captureConnectionMigration();m.hiddenPreference.externalChanged=true;
    assert.equal(m.importConnectionHidden(fresh),false);m.hiddenPreference.externalChanged=false;
    fresh=m.captureConnectionMigration();assert.equal(m.importConnectionHidden(fresh),true);
    assert.deepEqual([...m.hiddenHooks],['algo:digest:MD5']);assert.equal(localStorage.getItem(old),original);
    assert.equal(m.importConnectionHidden(fresh),false); // repeated confirmation is not a second migration.
  });
});
// Only this test's verified mkdtemp child is removed.
test.after(async () => { assert.equal(path.dirname(temporary), path.resolve(os.tmpdir())); assert.ok(path.basename(temporary).startsWith('idh-display-store-')); await rm(temporary, { recursive: true, force: true }); });

test('actual initial capture load fetches retained category8 KDF without rewriting its source category', async () => {
  await withStore(async m => {
    const calls=[],kdf={seq:42,category:8,algorithm:'PBKDF2-HMAC-SHA256',operation:'derive (rounds=10000)',kind:'observation',preview:'fixture',timeMs:1};
    globalThis.fetch=async path=>{const url=new URL(String(path),'http://fixture');const categories=url.searchParams.get('categories')??'';calls.push(categories);return Response.json({ok:true,events:categories.split(',').includes('8')?[kdf]:[],hasOlder:false});};
    m.store.selectedDeviceKey='fixture-device';m.store.chosenPkg='com.fixture';await m.capLoad();
    assert.ok(calls.some(c=>c.split(',').includes('8')),'initial crypto bootstrap must request native KDF category8');
    assert.deepEqual(m.store.capItems.map(e=>({seq:e.seq,category:e.category})),[{seq:42,category:8}]);
  });
});
