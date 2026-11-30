import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc';
import * as esbuild from 'esbuild-wasm';

const panel = path.dirname(fileURLToPath(import.meta.url));
const sourcePanel = process.env.IDH_LIFECYCLE_TEST_SOURCE || panel;
const temporary = await mkdtemp(path.join(os.tmpdir(), 'idh-lifecycle-'));
const sourceFiles = { dialog: 'components/AppDialog.vue', control: 'components/AppLifecycleControl.vue', app: 'App.vue' };
const sources = {}, bundles = {};
const stubStore = `import {reactive} from 'vue';
export const store=reactive({selectedDeviceKey:'device-a',chosenPkg:'com.fixture',apps:[{bundleId:'com.fixture',name:'Fixture',kind:'user',running:true},{bundleId:'com.system',name:'System',kind:'system',running:false},{bundleId:'com.history',name:'History',kind:'history',historyOnly:true,running:false}],devices:[{key:'device-a',label:'Phone A'}],appsFailed:false,appsError:'',devicesLoading:false,deviceSelecting:false,scope:new Set(),scopePending:new Set(),appControlOpen:false,appDialogOpen:true,deviceDialogOpen:false,view:'cc',capItems:[],wsState:'live',settingsOpen:false,settingsSection:'',settingsFocusGroup:''});
export const hiddenHooks=reactive(new Set());
export const calls=[],handlers={},toasts=[],panelDisplay=reactive({rail:true});
const invoke=(name,...args)=>{calls.push({name,args});return handlers[name]?handlers[name](...args):undefined;};
export const choosePackage=(pkg)=>{invoke('choose',pkg);store.chosenPkg=pkg;};
export const chooseDevice=(id)=>invoke('chooseDevice',id);
export const setAppScope=async(pkg,on)=>{if(handlers.scope)return invoke('scope',pkg,on);invoke('scope',pkg,on);on?store.scope.add(pkg):store.scope.delete(pkg);};
export const refreshApps=()=>Promise.resolve(invoke('refreshApps'));
export const refreshAgentHealth=()=>Promise.resolve(invoke('refreshAgentHealth'));
export const appStatus=(app)=>app.historyOnly?'仅历史记录':app.running?'进程在运行 · 加载未确认':'进程未运行';
export const agentConfirmed=()=>false;
export const toast=(value)=>invoke('toast',value);
export const savePanelDisplay=(value)=>Object.assign(panelDisplay,value);`;
for (const [kind, relative] of Object.entries(sourceFiles)) {
  const source = path.join(sourcePanel, 'src', relative);
  const html = await readFile(source, 'utf8');
  const { descriptor, errors } = parse(html, { filename: source });
  assert.deepEqual(errors, []);
  sources[kind] = { source, html, descriptor };
  const script = compileScript(descriptor, { id: `lifecycle-${kind}` }).content;
  const names = module => [...html.matchAll(new RegExp(`import\\s*\\{([^}]+)\\}\\s*from ['"]${module}['"]`, 'g'))]
    .flatMap(m => m[1].split(',').map(s => s.trim()).filter(s => s && !s.startsWith('type ')));
  const mockNames = { naive: names('naive-ui'), icons: names('@vicons/ionicons5') };
  const output = path.join(temporary, `${kind}.mjs`);
  const result = await esbuild.build({
    stdin: { contents: script + `\nimport {store as fixtureStore,calls,handlers} from '${kind === 'app' ? './store' : '../store'}';import {nextTick,createRenderer} from 'vue';export {fixtureStore,calls,handlers,nextTick,createRenderer};`, sourcefile: source + '.ts', resolveDir: path.dirname(source), loader: 'ts' },
    bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
    alias: { vue: path.join(panel, 'node_modules/vue/dist/vue.runtime.esm-bundler.js') },
    define: { __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false' },
    plugins: [{ name: 'sfc-lifecycle-fixtures', setup(b) {
      b.onResolve({ filter: /^(\.\.\/|\.\/)store$/ }, () => ({ path: 'store', namespace: 'fixture' }));
      b.onResolve({ filter: /^(naive-ui|@vicons\/ionicons5)$/ }, a => ({ path: a.path === 'naive-ui' ? 'naive' : 'icons', namespace: 'fixture' }));
      b.onResolve({ filter: /\.vue$/ }, () => ({ path: 'child', namespace: 'fixture' }));
      b.onResolve({ filter: /\.svg$/ }, () => ({ path: 'asset', namespace: 'fixture' }));
      b.onResolve({ filter: /^\.\/appearance$/ }, () => ({ path: 'appearance', namespace: 'fixture' }));
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: name }) => ({ contents: name === 'store' ? stubStore : name === 'appearance' ? `import {ref} from 'vue';export const isDark=ref(false);export const useAppearance=()=>{};` : name === 'child' ? 'export default {};' : name === 'asset' ? 'export default "fixture.svg";' : mockNames[name].map(n => `export const ${n}={};`).join('\n'), loader: 'js', resolveDir: panel }));
    } }],
  });
  await writeFile(output, result.outputFiles[0].contents);
  bundles[kind] = output;
}
let sequence = 0;
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const health = { ok: true, apps: [{ bundleId: 'com.fixture', pid: 42, processGeneration: 'g-b' }, { bundleId: 'com.fixture', pid: 41, processGeneration: 'g-a' }] };
async function fixture(kind, run) {
  const previousFetch = globalThis.fetch, previousDocument = globalThis.document;
  delete globalThis.document;
  const network = [], networkHandlers = {};
  globalThis.fetch = async (url, init) => {
    const call = { url: String(url), method: init?.method || 'GET', device: new Headers(init?.headers).get('X-IDH-Device'), body: init?.body ? JSON.parse(String(init.body)) : null };
    network.push(call);
    const value = networkHandlers[call.method] ? await networkHandlers[call.method](call) : call.method === 'POST' ? { ok: true, stopped: true, relaunched: true } : health;
    return value instanceof Response ? value : Response.json(value);
  };
  const m = await import(pathToFileURL(bundles[kind]).href + '?fixture=' + (++sequence));
  globalThis.document = { title: '', querySelector: () => null };
  let vm; const events = [], setup = m.default.setup;
  m.default.setup = (props, context) => { vm = setup(props, context); return () => null; };
  const renderer = m.createRenderer({ createComment: () => ({}), insert() {}, remove() {}, parentNode: () => null, nextSibling: () => null, createElement: () => ({}), createText: () => ({}), setText() {}, setElementText() {}, patchProp() {} });
  const app = renderer.createApp(m.default, { show: true, onClose: () => events.push(['close']), onControl: action => events.push(['control', action]) });
  app.mount({}); const props = app._instance.props;
  try { await run({ m, vm, props, events, network, networkHandlers, unmount: () => app.unmount() }); }
  finally { if (app._instance) app.unmount(); globalThis.fetch = previousFetch; if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument; }
}
const writes = network => network.filter(c => c.method === 'POST');

test('actual three SFC templates compile', () => {
  for (const { source, descriptor } of Object.values(sources)) assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename: source, id: 'lifecycle-regression' }).errors, []);
});
test('topbar has one lifecycle button, no second restart menu or picker control callback', () => {
  const control = sources.control.descriptor.template.content;
  assert.equal((control.split('<n-modal')[0].match(/<n-button\b/g) || []).length, 1);
  assert.doesNotMatch(control, /n-dropdown|应用操作|重新启动应用/);
  assert.doesNotMatch(sources.app.html, /@control=|ref="appControl"/);
  assert.match(control, /设备发现已有进程/);
});
test('picker matches the 760x640 categorized/search/list surface without a current-App card or restart action', () => {
  assert.match(sources.dialog.html, /width:'min\(760px/); assert.match(sources.dialog.html, /height:'min\(640px/);
  assert.match(sources.dialog.html, /允许注入/); assert.match(sources.dialog.html, /:item-size="64"/);
  assert.doesNotMatch(sources.dialog.descriptor.template.content, /current-app|当前应用|重新启动|@click="control/);
});
test('selecting an installed or history-only App only selects/closes, never launches or changes injection', async () => fixture('dialog', async ({ m, vm, events, network }) => {
  for (const pkg of ['com.fixture', 'com.history']) vm.pick(pkg);
  assert.deepEqual(m.calls.filter(c => c.name === 'choose').map(c => c.args), [['com.fixture'], ['com.history']]);
  assert.deepEqual(events, [['close'], ['close']]); assert.equal(network.length, 0); assert.equal(m.calls.filter(c => c.name === 'scope').length, 0);
}));
test('unknown or hidden picker rows cannot change the selected App', async () => fixture('dialog', async ({ m, vm, props, events }) => {
  vm.pick('com.missing'); props.show = false; vm.pick('com.system'); assert.equal(m.fixtureStore.chosenPkg, 'com.fixture'); assert.equal(events.length, 0);
}));
test('categories/search retain history viewing and distinguish empty, search and failed reads', async () => fixture('dialog', async ({ m, vm }) => {
  assert.deepEqual(vm.tabs.map(x => x[1]), ['已开启', '个人应用', '系统应用']);
  vm.tab.value = 'user'; assert.ok(vm.apps.value.some(a => a.historyOnly));
  vm.tab.value = 'system'; assert.deepEqual(vm.apps.value.map(a => a.bundleId), ['com.system']);
  vm.q.value = ' missing '; assert.equal(vm.apps.value.length, 0); assert.equal(vm.emptyText.value, '没有匹配的应用');
  vm.q.value = ''; vm.tab.value = 'injected'; assert.equal(vm.emptyText.value, '当前设备还没有允许注入的应用');
  m.fixtureStore.appsFailed = true; assert.match(vm.emptyText.value, /读取失败/);
}));
test('successful real SFC injection switch calls its imported read refreshes and never reports a ReferenceError as failure', async () => fixture('dialog', async ({ m, vm, network }) => {
  await vm.toggleInject('com.fixture', true); assert.ok(m.fixtureStore.scope.has('com.fixture'));
  assert.equal(vm.toastMsg.value, '已允许下次启动时注入');
  assert.equal(m.calls.filter(c => c.name === 'scope').length, 1);
  assert.equal(m.calls.filter(c => c.name === 'refreshApps').length, 1); assert.equal(m.calls.filter(c => c.name === 'refreshAgentHealth').length, 1);
  assert.equal(writes(network).length, 0);
}));
test('hidden/history-only or failed/loading/switching device cannot write injection settings', async () => fixture('dialog', async ({ m, vm, props }) => {
  await vm.toggleInject('com.history', true);
  props.show = false; await vm.toggleInject('com.fixture', true); props.show = true;
  for (const field of ['appsFailed', 'devicesLoading', 'deviceSelecting']) { m.fixtureStore[field] = true; await vm.toggleInject('com.fixture', true); m.fixtureStore[field] = false; }
  m.fixtureStore.scopePending.add('device-a'); await vm.toggleInject('com.fixture', true);
  assert.equal(m.calls.filter(c => c.name === 'scope').length, 0);
}));
test('pending injection prevents repeated writes, row switching and dismissal; failure remains unconfirmed', async () => fixture('dialog', async ({ m, vm, events }) => {
  const wait = deferred(); m.handlers.scope = () => wait.promise;
  const first = vm.toggleInject('com.fixture', true); await vm.toggleInject('com.system', true); vm.pick('com.system'); vm.close();
  assert.equal(m.calls.filter(c => c.name === 'scope').length, 1); assert.equal(events.length, 0);
  wait.reject(Error('network_readback_failed')); await first; assert.match(vm.toastMsg.value, /无法确认设备设置/); assert.equal(vm.busy.value, false);
}));
test('scope completion cannot update a changed device, A-B-A context, or reopened picker', async () => {
  for (const change of [({ m }) => { m.fixtureStore.selectedDeviceKey = 'device-b'; }, ({ m }) => { m.fixtureStore.selectedDeviceKey = 'device-b'; m.fixtureStore.selectedDeviceKey = 'device-a'; }, ({ props }) => { props.show = false; props.show = true; }]) {
    await fixture('dialog', async f => { const wait = deferred(); f.m.handlers.scope = () => wait.promise; const task = f.vm.toggleInject('com.fixture', true); change(f); wait.resolve(); await task; assert.equal(f.vm.toastMsg.value, ''); assert.equal(f.m.calls.filter(c => c.name === 'refreshApps').length, 0); });
  }
});
test('unmounted picker does not publish a late injection result', async () => fixture('dialog', async ({ m, vm, unmount }) => {
  const wait = deferred(); m.handlers.scope = () => wait.promise; const task = vm.toggleInject('com.fixture', true); unmount(); wait.resolve(); await task;
  assert.equal(vm.toastMsg.value, ''); assert.equal(m.calls.filter(c => c.name === 'refreshApps').length, 0);
}));
test('known runtime exposes stop/start while unknown, history, failed or missing targets stay disabled', async () => fixture('control', async ({ m, vm }) => {
  assert.equal(vm.disabled.value, false); assert.equal(vm.label.value, '终止 Fixture');
  m.fixtureStore.apps[0].running = false; assert.equal(vm.label.value, '启动 Fixture');
  m.fixtureStore.apps[0].running = undefined; assert.equal(vm.disabled.value, true);
  m.fixtureStore.apps[0].running = true;
  for (const field of ['devicesLoading', 'deviceSelecting']) { m.fixtureStore[field] = true; assert.equal(vm.disabled.value, true); m.fixtureStore[field] = false; }
  m.fixtureStore.apps[0].running = true; m.fixtureStore.appsFailed = true; assert.equal(vm.disabled.value, true);
  m.fixtureStore.appsFailed = false; m.fixtureStore.chosenPkg = 'com.history'; assert.equal(vm.disabled.value, true);
  m.fixtureStore.chosenPkg = ''; assert.equal(vm.disabled.value, true);
}));
test('preparation is read-only and stop confirmation sends exact device/App/generation set once', async () => fixture('control', async ({ m, vm, network }) => {
  await vm.prepare('stop'); assert.equal(vm.show.value, true); assert.equal(writes(network).length, 0);
  assert.deepEqual(vm.intent.value.processGenerations, ['g-a', 'g-b']);
  await vm.confirm(); const posts = writes(network); assert.equal(posts.length, 1); assert.equal(posts[0].url, '/api/apps/stop');
  assert.equal(posts[0].device, 'device-a'); assert.deepEqual(posts[0].body, { bundleId: 'com.fixture', processGenerations: ['g-a', 'g-b'] });
  assert.equal(vm.show.value, false); assert.equal(vm.intent.value, null); assert.equal(vm.working.value, false);
  assert.match(m.calls.find(c => c.name === 'toast').args[0], /已终止/); await vm.confirm(); assert.equal(writes(network).length, 1);
}));
test('start preserves the real iOS relaunch boundary and requires explicit confirmation', async () => fixture('control', async ({ m, vm, network, networkHandlers }) => {
  m.fixtureStore.apps[0].running = false; networkHandlers.GET = () => ({ ok: true, apps: [] });
  await vm.prepare('restart'); assert.equal(writes(network).length, 0); assert.equal(vm.show.value, true);
  await vm.confirm(); assert.equal(writes(network)[0].url, '/api/apps/relaunch'); assert.deepEqual(writes(network)[0].body.processGenerations, []);
  assert.match(m.calls.find(c => c.name === 'toast').args[0], /已打开/);
}));
test('cancel and modal dismissal clear intent; a delayed positive event never mutates', async () => {
  for (const close of [vm => { vm.show.value = false; }, vm => vm.cancel()]) await fixture('control', async ({ vm, network }) => {
    await vm.prepare('stop'); close(vm); await vm.confirm(); assert.equal(vm.show.value, false); assert.equal(vm.intent.value, null); assert.equal(writes(network).length, 0);
  });
});
test('runtime change between preparation and confirmation cancels with zero writes', async () => fixture('control', async ({ m, vm, network }) => {
  await vm.prepare('stop'); m.fixtureStore.apps[0].running = false; await vm.confirm(); assert.equal(writes(network).length, 0); assert.equal(vm.show.value, false);
}));
test('failed catalog, switching/loading device or history-only transition before confirmation never sends a write', async () => {
  for (const change of [m => { m.fixtureStore.appsFailed = true; }, m => { m.fixtureStore.deviceSelecting = true; }, m => { m.fixtureStore.devicesLoading = true; }, m => { m.fixtureStore.apps[0].historyOnly = true; }]) await fixture('control', async ({ m, vm, network }) => {
    await vm.prepare('stop'); change(m); await vm.confirm(); assert.equal(writes(network).length, 0);
  });
});
test('runtime changing during snapshot read cannot open a misleading confirmation', async () => fixture('control', async ({ m, vm, network, networkHandlers }) => {
  const wait = deferred(); networkHandlers.GET = () => wait.promise; const task = vm.prepare('stop'); m.fixtureStore.apps[0].running = false; wait.resolve(health); await task;
  assert.equal(vm.show.value, false); assert.equal(vm.intent.value, null); assert.equal(writes(network).length, 0);
}));
test('fresh Agent process contradicting stopped catalog cancels start confirmation instead of hiding a restart', async () => fixture('control', async ({ m, vm, network }) => {
  m.fixtureStore.apps[0].running = false; await vm.prepare('restart'); assert.equal(vm.show.value, false); assert.equal(writes(network).length, 0);
}));
test('target change and A-B-A during read invalidate old device/App intents', async () => {
  for (const change of [m => { m.fixtureStore.selectedDeviceKey = 'device-b'; }, m => { m.fixtureStore.chosenPkg = 'com.system'; }, m => { m.fixtureStore.selectedDeviceKey = 'device-b'; m.fixtureStore.selectedDeviceKey = 'device-a'; }]) await fixture('control', async ({ m, vm, network, networkHandlers }) => {
    const wait = deferred(); networkHandlers.GET = () => wait.promise; const task = vm.prepare('stop'); change(m); wait.resolve(health); await task; await vm.confirm(); assert.equal(vm.show.value, false); assert.equal(writes(network).length, 0);
  });
});
test('bad PID, missing generation, duplicate identity or failed snapshot never permits a mutation', async () => {
  for (const reply of [{ ok: false, apps: [] }, { ok: true, apps: [{ bundleId: 'com.fixture', pid: 0, processGeneration: 'g' }] }, { ok: true, apps: [{ bundleId: 'com.fixture', pid: 42 }] }, { ok: true, apps: [health.apps[0], health.apps[0]] }]) await fixture('control', async ({ vm, network, networkHandlers }) => {
    networkHandlers.GET = () => reply; await vm.prepare('stop'); await vm.confirm(); assert.equal(vm.show.value, false); assert.equal(writes(network).length, 0);
  });
});
test('busy confirmation resists duplicate positives and cancel, while server rejection stays visible', async () => fixture('control', async ({ vm, network, networkHandlers }) => {
  const wait = deferred(); networkHandlers.POST = () => wait.promise; await vm.prepare('stop'); const first = vm.confirm(); await vm.confirm();
  vm.show.value = false; assert.equal(vm.show.value, true); assert.equal(writes(network).length, 1);
  wait.resolve({ ok: false, error: 'stale_generation' }); await first; assert.equal(vm.show.value, true); assert.match(vm.error.value, /stale_generation/); assert.equal(vm.working.value, false);
}));
test('a late mutation reply cannot toast or refresh a newly selected target', async () => fixture('control', async ({ m, vm, networkHandlers }) => {
  const wait = deferred(); networkHandlers.POST = () => wait.promise; await vm.prepare('stop'); const task = vm.confirm(); m.fixtureStore.selectedDeviceKey = 'device-b'; wait.resolve({ ok: true, stopped: true }); await task;
  assert.equal(vm.show.value, false); assert.equal(m.calls.filter(c => ['toast', 'refreshApps', 'refreshAgentHealth'].includes(c.name)).length, 0);
}));
test('unmounted lifecycle control never publishes a late mutation reply', async () => fixture('control', async ({ m, vm, networkHandlers, unmount }) => {
  const wait = deferred(); networkHandlers.POST = () => wait.promise; await vm.prepare('stop'); const task = vm.confirm(); unmount(); wait.resolve({ ok: true, stopped: true }); await task;
  assert.equal(m.calls.filter(c => ['toast', 'refreshApps', 'refreshAgentHealth'].includes(c.name)).length, 0);
}));
test('binary navigation is one entry, symbols stays a real internal view and mobile selection maps without a write', async () => fixture('app', async ({ m, vm }) => {
  assert.equal(vm.NAV.filter(x => x.key === 'dump').length, 1); assert.equal(vm.NAV.find(x => x.key === 'dump').label, '二进制'); assert.ok(!vm.NAV.some(x => x.key === 'symbols'));
  assert.ok(vm.NAV.some(x => x.key === 'files')); assert.ok(vm.NAV.some(x => x.key === 'kc'));
  m.fixtureStore.view = 'symbols'; assert.equal(vm.navigationView.value, 'dump'); assert.equal(vm.boardSelection.value, 'dump'); assert.equal(m.fixtureStore.view, 'symbols');
  vm.boardSelection.value = 'files'; assert.equal(m.fixtureStore.view, 'files');
  assert.match(sources.app.html, /<BinaryWorkspace v-if="store.view === 'dump' \|\| store.view === 'symbols'"/); assert.doesNotMatch(sources.app.html, /import (SymbolsPanel|DumpPanel)/);
}));
test.after(async () => { await rm(temporary, { recursive: true, force: true }); });
