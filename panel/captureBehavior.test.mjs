import { archiveResponse } from './archiveStreamFixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse, compileScript } from '@vue/compiler-sfc';
import * as esbuild from 'esbuild-wasm';

const panel = path.dirname(fileURLToPath(import.meta.url));
const temporary = await mkdtemp(path.join(os.tmpdir(), 'idh-capture-component-'));
const output = path.join(temporary, 'capture.mjs');
const filename = path.join(panel, 'src/components/CapturePanel.vue');
const { descriptor } = parse(await readFile(filename, 'utf8'), { filename });
const script = compileScript(descriptor, { id: 'capture-behavior' }).content;
await esbuild.build({ stdin: { contents: script + "\nimport { createRenderer } from 'vue';\nexport { store, nextTick, createRenderer, savePanelDisplay };",
  sourcefile: filename + '.ts', resolveDir: path.dirname(filename), loader: 'ts' }, outfile: output,
  bundle: true, format: 'esm', platform: 'node', alias: { vue: path.join(panel, 'node_modules/vue/dist/vue.runtime.esm-bundler.js') },
  define: { __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false' },
  plugins: [{ name: 'unused-child-ui', setup(build) { build.onLoad({ filter: /\.vue$/ }, () => ({ contents: 'export default {}', loader: 'js' })); } }], logLevel: 'silent' });
let instance = 0;
const record = (seq, extra = {}) => ({ seq, timeMs: seq * 1000, category: 6, kind: 'network', algorithm: 'SOCKET', operation: 'connect',
  detail: 'fd=8 127.0.0.1:8088 result=ok', inputHex: '0041ff', ...extra });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

async function withCapture(action, kind = 'net') {
  const keys = ['document', 'location', 'localStorage', 'fetch', 'confirm'];
  const original = Object.fromEntries(keys.map(k => [k, globalThis[k]]));
  const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL, blobs = new Map(), downloads = [], values = new Map();
  let m, app, component;
  globalThis.confirm = () => true;
  globalThis.location = { origin: 'http://localhost:18766', hash: '' };
  globalThis.localStorage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)) };
  globalThis.document = { addEventListener() {}, removeEventListener() {}, getElementById: () => ({ scrollTo() {} }), querySelector: () => ({ focus() {} }),
    body: { appendChild() {} }, createElement: () => ({ href: '', download: '', click() { downloads.push({ name: this.download, blob: blobs.get(this.href) }); }, remove() {} }) };
  URL.createObjectURL = blob => { const url = 'blob:idh-fixture-' + blobs.size; blobs.set(url, blob); return url; };
  URL.revokeObjectURL = () => {};
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis,'fetch');
  let eventFetch = async () => Response.json({events:[],hasOlder:0});
  const oldHealthFixture = globalThis.__idhHistoryHealthFixture;
  Object.defineProperty(globalThis,'fetch',{configurable:true,get:()=>async(input,init)=>{
    if(new URL(String(input),'http://fixture').pathname==='/health'){
      const fixture=globalThis.__idhHistoryHealthFixture;
      return Response.json(typeof fixture==='function'?fixture():fixture||{ok:true,service:'idhjd',apps:[]});
    }
    return eventFetch(input,init);
  },set:value=>{eventFetch=value;}});
  globalThis.fetch = async () => Response.json({ events: [], hasOlder: 0 });
  try {
    m = await import(pathToFileURL(output) + '?case=' + (++instance));
    const setup = m.default.setup;
    m.default.setup = (props, context) => { component = setup(props, context); return () => null; };
    const renderer = m.createRenderer({ createComment: () => ({}), insert() {}, remove() {}, parentNode: () => null, nextSibling: () => null,
      createElement: () => ({}), createText: () => ({}), setText() {}, setElementText() {}, patchProp() {} });
    m.store.selectedDeviceKey = 'device-a'; m.store.chosenPkg = 'com.fixture';
    m.store.devices = [{ key: 'device-a', id: 'device-a', address: 'http://localhost:10148', label: '测试连接A', online: true, selected: true, identitySource: 'connection' }];
    m.store.apps = [{ bundleId: 'com.fixture', name: 'Fixture' }]; m.store.capItems = [record(1), record(2)];
    app = renderer.createApp(m.default, { kind }); app.mount({});
    await action({ m, c: component, downloads, unmount: () => { app.unmount(); app = null; }, readDownload: async i => JSON.parse(await downloads[i].blob.text()) });
  } finally {
    if(fetchDescriptor)Object.defineProperty(globalThis,'fetch',fetchDescriptor);else delete globalThis.fetch;
    if(oldHealthFixture===undefined)delete globalThis.__idhHistoryHealthFixture;else globalThis.__idhHistoryHealthFixture=oldHealthFixture;
    app?.unmount();
    for (const k of keys) { if (original[k] === undefined) delete globalThis[k]; else globalThis[k] = original[k]; }
    URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke;
  }
}

test('actual component applies network filters, validates ranges, and preserves paused empty snapshots', async () => {
  await withCapture(async ({ m, c }) => {
    m.store.capItems.push(record(3, { algorithm: 'HTTP', operation: 'GET', detail: 'GET https://example.test/x\n' })); await m.nextTick();
    c.filter.protocol = 'https'; c.filter.operation = 'GET'; c.filter.peer = 'EXAMPLE';
    assert.deepEqual(c.rows.value.map(c => c.seq), [3]);
    c.filter.min = 20; c.filter.max = 1; assert.ok(c.filterError.value); assert.equal(c.makeExportIntent(), null);
    c.resetFilter(); m.store.capItems = []; c.jumpLatest(); c.filter.paused = true; await m.nextTick();
    m.store.capItems.push(record(4)); assert.equal(c.rows.value.length, 0);
    c.openExport(); assert.equal(c.exportIntent.value.page.length, 0);
  });
});

test('tool-related folding changes presentation only, keeps full export and labels real network fields', async () => {
  await withCapture(async ({ m, c, readDownload }) => {
    assert.equal(c.toolProbeCount.value, 2);
    assert.equal(c.displayRows.value.length, 0);
    assert.equal(c.rows.value.length, 2);
    const original = JSON.stringify(m.store.capItems);
    c.openExport(); await c.beginExport();
    const out = await readDownload(0);
    assert.equal(out.events.length, 2);
    c.toolProbesExpanded.value = true;
    assert.equal(c.displayRows.value.length, 2);
    assert.equal(JSON.stringify(m.store.capItems), original);
    assert.deepEqual(c.HEAD_LABELS.net, ['入口', '内容预览 / 对端', '操作']);
    m.store.apps = [{bundleId:'com.fixture',historyOnly:true}];
    assert.match(c.listFootLeft.value, /仅历史入口/);
  });
});

test('actual manifest download freezes records, target, selection and filters at opening', async () => {
  await withCapture(async ({ m, c, downloads, readDownload }) => {
    c.filter.peer = '127'; c.openExport(); m.store.capItems[1].inputHex = 'changed'; m.store.capItems.push(record(3));
    c.filter.peer = 'different'; await c.beginExport();
    assert.equal(downloads.length, 1); const out = await readDownload(0);
    assert.equal(out.format, 'idh.events.export'); assert.equal(out.source.connectionId, 'device-a');
    assert.equal(out.source.bundleId, 'com.fixture'); assert.equal(out.source.identitySource, 'connection');
    assert.equal(out.statistics.records, 2); assert.equal(out.events[0].inputHex, '0041ff'); assert.equal(out.filters.peer, '127');
    assert.equal(out.selection.scope, 'current-page'); assert.equal(out.coverage.reachedOldestAvailable, false);
    assert.match(c.exportProgress.value, /已生成/);
  });
});

test('normal export confirms loaded filtered records and preserves fields, source and explicit scope', async () => {
  await withCapture(async ({ c, downloads, readDownload }) => {
    c.downloadView(); assert.equal(downloads.length, 1); const out = await readDownload(0);
    assert.equal(out.format, 'idh.events.export'); assert.equal(out.events.length, 2); assert.equal(out.events[0].inputHex, '0041ff');
    assert.equal(out.selection.scope, 'loaded-matches'); assert.equal(out.source.connectionId, 'device-a');
    assert.match(downloads[0].name, /^idh-loaded-matches-net-com.fixture-/);
  });
});

test('actual archive export follows raw filtered-empty pages, pins device and includes category8 only for App scope', async () => {
  await withCapture(async ({ c, downloads, readDownload }) => {
    const data = Array.from({ length: 201 }, (_, i) => record(i + 1, { operation: i === 0 ? 'wanted' : 'skip' }));
    data.push(record(202, { category: 8 })); const calls = [];
    globalThis.fetch = async (input, init) => {
      assert.match(String(input), /\/api\/apps\/com.fixture\/export$/);
      assert.equal(init.method, 'POST'); const categories = JSON.parse(init.body).categories;
      calls.push({ device: new Headers(init.headers).get('X-IDH-Device'), categories });
      const eligible = data.filter(c => !categories || categories.includes(c.category)).sort((a, b) => b.seq - a.seq);
      const pages = []; for (let i = 0; i < eligible.length || i === 0; i += 200) pages.push(eligible.slice(i, i + 200).reverse());
      return archiveResponse(pages);
    };
    c.filter.operation = 'wanted'; c.openExport(); await c.beginExport('archive-matches');
    const filtered = await readDownload(0); assert.equal(filtered.statistics.records, 1); assert.equal(filtered.events[0].seq, 1);
    assert.equal(filtered.coverage.scannedRecords, 201); assert.equal(filtered.coverage.pages, 2);
    await c.beginExport('app-archive'); const all = await readDownload(1);
    assert.equal(downloads.length, 2); assert.equal(all.statistics.records, 202); assert.equal(all.selection.filtersApplied, false);
    assert.equal(all.events[0].category, 8); assert.equal(all.coverage.atomicSnapshot, false);
    assert.ok(calls.every(c => c.device === 'device-a')); assert.ok(calls.some(c => c.categories === undefined));
  });
});

test('actual 300-record history page uses 200+100 and commits its cursor only after success', async () => {
  await withCapture(async ({ m, c }) => {
    m.savePanelDisplay({ limit: 300, density: 'standard' }); m.store.capItems = [record(401)]; c.jumpLatest(); await m.nextTick(); m.store.capHasOlder.net = true;
    const data = Array.from({ length: 400 }, (_, i) => record(i + 1)), limits = [];
    globalThis.fetch = async input => {
      const url = new URL(String(input), 'http://localhost'), limit = Number(url.searchParams.get('limit')), before = Number(url.searchParams.get('before'));
      limits.push(limit); const eligible = data.filter(c => c.seq < before).sort((a, b) => b.seq - a.seq);
      return Response.json({ events: eligible.slice(0, limit).reverse(), hasOlder: eligible.length > limit ? 1 : 0 });
    };
    await c.prevPage(); assert.deepEqual(limits, [200, 100]); assert.equal(c.rows.value.length, 301);
    assert.equal(new Set(c.rows.value.map(c => c.seq)).size, 301); assert.equal(c.rows.value[0].seq, 101); assert.equal(c.rows.value.at(-1).seq, 401);
    assert.equal(c.cursorStack.value.length, 1);
    globalThis.fetch = async () => Response.json({ error: 'fixture failure' }, { status: 500 });
    await c.prevPage(); assert.equal(c.cursorStack.value.length, 1); assert.equal(c.rows.value.length, 301);
    assert.match(c.pageError.value, /fixture failure/); assert.equal(c.pageLoading.value, false);
  });
});

test('actual A-B-A history late success and error cannot replace a new page or clear its loading', async () => {
  for (const fail of [false, true]) await withCapture(async ({ m, c }) => {
    m.store.capItems = [record(400)]; c.jumpLatest(); await m.nextTick(); m.store.capHasOlder.net = true; const old = deferred(), fresh = deferred(); let calls = 0;
    globalThis.fetch = async () => (++calls === 1 ? old.promise : fresh.promise);
    const pendingOld = c.prevPage(); await new Promise(resolve=>setImmediate(resolve)); m.store.selectedDeviceKey = 'device-b'; m.store.selectedDeviceKey = 'device-a';
    m.store.capItems = [record(400)]; await m.nextTick(); const pendingFresh = c.prevPage(); await new Promise(resolve=>setImmediate(resolve));
    if (fail) old.reject(Error('old failure')); else old.resolve(Response.json({ events: [record(111)], hasOlder: 0 }));
    await pendingOld; assert.equal(c.pageLoading.value, true); assert.equal(c.pageError.value, '');
    assert.equal(c.cursorStack.value.length, 0);
    fresh.resolve(Response.json({ events: [record(1)], hasOlder: 0 })); await pendingFresh;
    assert.equal(c.pageLoading.value, false); assert.deepEqual(c.rows.value.map(c => c.seq), [1,400]); assert.equal(c.cursorStack.value.length, 1);
  });
});

test('actual export cancellation, target switch and unmount prevent late downloads', async () => {
  for (const action of ['cancel', 'target', 'unmount']) await withCapture(async ({ m, c, downloads, unmount }) => {
    const pending = deferred(); globalThis.fetch = async () => pending.promise;
    c.openExport(); const result = c.beginExport('archive-matches');
    if (action === 'cancel') c.cancelExport();
    if (action === 'target') { m.store.selectedDeviceKey = 'device-b'; m.store.selectedDeviceKey = 'device-a'; }
    if (action === 'unmount') unmount();
    pending.resolve(archiveResponse([[record(1)]])); await result;
    assert.equal(downloads.length, 0); assert.equal(c.exportBusy.value, false); assert.equal(c.exportError.value, '');
  });
});

test('actual export error never downloads a partial result and permits explicit retry', async () => {
  await withCapture(async ({ c, downloads }) => {
    globalThis.fetch = async () => archiveResponse([[record(2)]], { end: [{ type: 'error', error: 'offline', message: 'offline' }] });
    c.openExport(); await c.beginExport('archive-matches'); assert.equal(downloads.length, 0); assert.match(c.exportError.value, /offline/);
    globalThis.fetch = async () => archiveResponse([[record(1)]]);
    await c.beginExport('archive-matches'); assert.equal(downloads.length, 1); assert.equal(c.exportError.value, '');
  });
});

test('actual device metadata polls do not reset history or cancel export for the same owner', async () => {
  await withCapture(async ({ m, c, downloads }) => {
    c.pagedItems.value = [record(1)]; c.cursorStack.value = [null];
    c.openExport(); const pending = deferred(); globalThis.fetch = async () => pending.promise;
    const result = c.beginExport('archive-matches');
    // The initial absent preferenceKey and the explicit connection key mean the same owner.
    m.store.devices = [{ ...m.store.devices[0], label: 'renamed metadata', preferenceKey: 'device-a' }];
    assert.equal(c.cursorStack.value.length, 1); assert.equal(c.exportBusy.value, true);
    m.store.devices = [{ ...m.store.devices[0], online: true }];
    assert.equal(c.cursorStack.value.length, 1); assert.equal(c.exportBusy.value, true);
    pending.resolve(archiveResponse([[record(1)]])); await result;
    assert.equal(downloads.length, 1);
  });
});

test('actual changed physical preference owner cancels export even if the route is unchanged', async () => {
  await withCapture(async ({ m, c, downloads }) => {
    m.store.devices = [{ ...m.store.devices[0], preferenceKey: 'usb:one' }];
    c.openExport(); const pending = deferred(); globalThis.fetch = async () => pending.promise;
    const result = c.beginExport('archive-matches');
    m.store.devices = [{ ...m.store.devices[0], preferenceKey: 'usb:two' }];
    pending.resolve(archiveResponse([[record(1)]])); await result;
    assert.equal(downloads.length, 0); assert.equal(c.exportBusy.value, false);
  });
});

test('actual system-kind changes cannot keep a history page narrowed to the previous kind', async () => {
  await withCapture(async ({ c }) => {
    c.pagedItems.value = [record(1, { category: 4 })]; c.cursorStack.value = [null]; c.currentBeforeSeq.value = 10;
    c.filter.kind = 'system'; assert.equal(c.pagedItems.value, null); assert.deepEqual(c.cursorStack.value, []);
  }, 'system');
});

test.after(async () => { await rm(temporary, { recursive: true, force: true }); });

// New workflow: the short Export action is not the archive reader and never drops provenance.
test('normal export cancellation and target replacement during confirmation produce no download', async () => {
  await withCapture(async ({m,c,downloads}) => {
    let question = ''; globalThis.confirm = text => { question=text; return false; };
    c.downloadView(); assert.match(question,/当前筛选后已加载的 2 条/); assert.equal(downloads.length,0);
    globalThis.confirm = () => { m.store.selectedDeviceKey='device-b'; return true; };
    c.downloadView(); await m.nextTick(); assert.equal(downloads.length,0);
  });
});
test('normal export snapshots filtered loaded data in ascending order without reading an archive', async () => {
  await withCapture(async ({m,c,downloads,readDownload}) => {
    m.store.capItems=[record(1),record(2,{operation:'send'}),record(3)]; await m.nextTick();
    c.filter.operation='connect';
    globalThis.fetch=async()=>{throw Error('Normal export must not request an archive');};
    c.downloadView(); const output=await readDownload(0);
    assert.deepEqual(output.events.map(e=>e.seq),[1,3]);assert.equal(output.selection.scope,'loaded-matches');
    assert.equal(output.coverage.reachedOldestAvailable,false);assert.equal(downloads.length,1);
  });
});

function timelineList(c) {
 const el={scrollTop:20,clientHeight:40,isConnected:true,
  get scrollHeight(){return c.displayRows.value.length*20;},
  getBoundingClientRect(){return {top:0,bottom:40,height:40};},
  querySelectorAll(){return c.displayRows.value.map((row,index)=>({dataset:{eventSeq:String(row.seq)},getBoundingClientRect(){return {top:index*20-el.scrollTop,bottom:(index+1)*20-el.scrollTop,height:20};},focus(){}}));},
  querySelector(selector){const seq=Number(selector.match(/data-event-seq="(\d+)"/)?.[1]);return this.querySelectorAll().find(row=>Number(row.dataset.eventSeq)===seq)||null;},
  scrollTo({top}){this.scrollTop=top;}};
 c.listElement.value=el;return el;
}
const historyRecord=seq=>record(seq,{detail:'fd=9 203.0.113.10:443 result=ok'});
const eventRows=(data,input)=>{
 const url=new URL(String(input),'http://fixture'),before=Number(url.searchParams.get('before')),limit=Number(url.searchParams.get('limit'));
 const eligible=data.filter(row=>row.seq<before).sort((a,b)=>b.seq-a.seq);
 return Response.json({events:eligible.slice(0,limit).reverse(),hasOlder:eligible.length>limit?1:0});
};
test('two actual history batches prepend atomically, keep current rows and anchor, and normal export covers the complete loaded timeline',async()=>{
 await withCapture(async({m,c,readDownload})=>{
  m.savePanelDisplay({limit:100,density:'standard'});m.store.capItems=[historyRecord(200),historyRecord(201),historyRecord(202)];c.jumpLatest();await m.nextTick();
  m.store.capHasOlder.net=true;c.followLatest.value=false;const el=timelineList(c);c.selectRow(historyRecord(201));
  const data=Array.from({length:199},(_,i)=>historyRecord(i+1));let reads=0;
  globalThis.fetch=async input=>{reads++;return eventRows(data,input);};
  await c.prevPage();assert.equal(c.rows.value.length,103);assert.equal(c.rows.value[0].seq,100);assert.equal(c.rows.value.at(-1).seq,202);
  assert.equal(c.sel.value,201);assert.equal(c.selDetail.value.seq,201);assert.equal(el.querySelector('[data-event-seq="201"]').getBoundingClientRect().top,0);
  await c.prevPage();assert.equal(c.rows.value.length,202);assert.equal(new Set(c.rows.value.map(r=>r.seq)).size,202);assert.equal(reads,2);
  assert.equal(c.rows.value[0].seq,1);assert.equal(c.rows.value.at(-1).seq,202);assert.equal(el.querySelector('[data-event-seq="201"]').getBoundingClientRect().top,0);
  c.downloadView();const output=await readDownload(0);assert.equal(output.events.length,202);assert.equal(output.selection.scope,'loaded-matches');assert.equal(output.selection.sourceMode,'loaded-timeline');
  assert.deepEqual(output.events.map(r=>r.seq),Array.from({length:202},(_,i)=>i+1));assert.equal(reads,2,'normal export does not re-read the archive');
 });
});
test('top-edge scrolling loads older rows; arrivals during the read do not steal the reading anchor; failed reads keep all rows',async()=>{
 await withCapture(async({m,c})=>{
  m.savePanelDisplay({limit:100,density:'standard'});m.store.capItems=[historyRecord(200),historyRecord(201),historyRecord(202)];c.jumpLatest();await m.nextTick();m.store.capHasOlder.net=true;
  const el=timelineList(c);el.scrollTop=0;const pending=deferred();globalThis.fetch=async()=>pending.promise;
  c.onScroll({target:el});assert.equal(c.pageLoading.value,true);await new Promise(resolve=>setImmediate(resolve));
  m.store.capItems.push(historyRecord(203));await m.nextTick();assert.equal(el.scrollTop,0);assert.equal(c.rows.value.at(-1).seq,203);
  pending.resolve(Response.json({events:Array.from({length:100},(_,i)=>historyRecord(i+100)),hasOlder:1}));
  for(let i=0;i<12&&c.pageLoading.value;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(c.rows.value.length,104);assert.equal(el.querySelector('[data-event-seq="200"]').getBoundingClientRect().top,0);
  const before=JSON.stringify(c.rows.value),scroll=el.scrollTop;globalThis.fetch=async()=>Response.json({error:'owned read failed'},{status:500});await c.prevPage();
  assert.equal(JSON.stringify(c.rows.value),before);assert.equal(el.scrollTop,scroll);assert.match(c.pageError.value,/owned read failed/);
 });
});
test('paused loaded history stays frozen while the owned timeline retains new rows, then resumes without dropping history',async()=>{
 await withCapture(async({m,c})=>{
  m.store.capItems=[historyRecord(3),historyRecord(4)];c.jumpLatest();await m.nextTick();m.store.capHasOlder.net=true;
  globalThis.fetch=async()=>Response.json({events:[historyRecord(1),historyRecord(2)],hasOlder:0});await c.prevPage();
  c.filter.paused=true;await m.nextTick();m.store.capItems.push(historyRecord(5));await m.nextTick();assert.deepEqual(c.rows.value.map(r=>r.seq),[1,2,3,4]);
  c.filter.paused=false;await m.nextTick();assert.deepEqual(c.rows.value.map(r=>r.seq),[1,2,3,4,5]);
 });
});
test('8000-row budget rejects a whole merge without evicting the selected or currently read records',async()=>{
 await withCapture(async({c})=>{
  c.selectRow(record(1));const before=JSON.stringify(c.rows.value);
  assert.equal(c.retainRecords(Array.from({length:8001},(_,i)=>record(i+1))),false);
  assert.equal(JSON.stringify(c.rows.value),before);assert.equal(c.sel.value,1);assert.match(c.timelineWarning.value,/8000.*归档导出/);
 });
});
test('a process-generation change during a real history read rejects the late batch and isolates the old loaded window',async()=>{
 await withCapture(async({m,c})=>{
  m.store.capItems=[historyRecord(10)];c.jumpLatest();await m.nextTick();m.store.capHasOlder.net=true;
  let healthReads=0;globalThis.__idhHistoryHealthFixture=()=>({ok:true,service:'idhjd',apps:[{bundleId:'com.fixture',pid:123,processGeneration:++healthReads===1?'generation-one':'generation-two'}]});
  globalThis.fetch=async()=>Response.json({events:[historyRecord(1)],hasOlder:0});await c.prevPage();
  assert.equal(healthReads,2);assert.equal(c.rows.value.length,0);assert.equal(c.sel.value,null);assert.match(c.pageError.value,/进程代变化/);assert.equal(c.followLatest.value,false,'explicit Jump latest remains enabled for recovery');
 });
});

test('absence of a live agent is not a new generation and must not discard previously loaded offline history',async()=>{
 await withCapture(async({m,c})=>{
  m.store.capItems=[historyRecord(3)];c.jumpLatest();await m.nextTick();
  let online=true;globalThis.__idhHistoryHealthFixture=()=>({ok:true,service:'idhjd',apps:online?[{bundleId:'com.fixture',pid:123,processGeneration:'same-generation'}]:[]});
  globalThis.fetch=async()=>Response.json({events:[historyRecord(2)],hasOlder:0});assert.equal(await c.loadServerPage(3),true);
  online=false;globalThis.fetch=async()=>Response.json({events:[historyRecord(1)],hasOlder:0});assert.equal(await c.loadServerPage(2),true);
  assert.deepEqual(c.rows.value.map(r=>r.seq),[1,2,3]);assert.equal(c.pageError.value,'');
 });
});
