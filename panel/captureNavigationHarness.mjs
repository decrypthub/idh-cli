// Integration harness: real App template, CapturePanel setup, store and API.
// Only visual widget/theme adapters and unrelated tool panels are stubbed; pixel QA uses the browser.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const dependencies = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(dependencies, 'package.json'));
const { parse, compileScript } = require('@vue/compiler-sfc'), esbuild = require('esbuild-wasm');

export const navigationRecord = (seq, extra = {}) => ({ seq, timeMs: seq * 1000, category: 6, kind: 'network',
  algorithm: 'SOCKET', operation: 'connect', detail: 'fd=8 127.0.0.1:8088 result=ok', inputHex: '0041ff', ...extra });
export const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

export async function withNavigation(action, options = {}) {
  const panel = options.sourceRoot ? path.join(options.sourceRoot, 'panel') : dependencies;
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'idh-navigation-'));
  const output = path.join(temporary, 'navigation.mjs');
  await esbuild.build({ stdin: { contents: `import App from './src/App.vue'; import {store} from './src/store';
      import {createRenderer,nextTick} from 'vue'; export {App,store,createRenderer,nextTick};`, resolveDir: panel, loader: 'ts' },
    outfile: output, bundle: true, format: 'esm', platform: 'node', nodePaths: [path.join(dependencies, 'node_modules')],
    alias: { vue: path.join(dependencies, 'node_modules/vue/dist/vue.runtime.esm-bundler.js') },
    define: { __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false' },
    plugins: [{ name: 'navigation-sfc', setup(build) {
      build.onResolve({ filter: /^naive-ui$/ }, () => ({ path: 'widgets', namespace: 'navigation-presentation' }));
      build.onResolve({ filter: /(?:^|\/)appearance$/ }, () => ({ path: 'theme', namespace: 'navigation-presentation' }));
      build.onLoad({ filter: /.*/, namespace: 'navigation-presentation' }, args => ({ loader: 'js', contents: args.path === 'theme'
        ? "export const isDark={__v_isRef:true,value:false};export function useAppearance(){}"
        : "export const darkTheme={},zhCN={},dateZhCN={};export const NPopover={setup:(_,c)=>()=>c.slots.default?.()};export const NAlert={inheritAttrs:false,setup(_,c){return()=>c.slots.default?.()}};export const NModal={inheritAttrs:false,props:['show'],setup(p,c){return()=>p.show?c.slots.default?.():null}};" }));
      build.onLoad({ filter: /\.vue$/ }, async args => {
        const name = path.basename(args.path);
        if (name !== 'App.vue' && name !== 'CapturePanel.vue') return { contents: 'export default {render(){return null}}', loader: 'js' };
        const { descriptor } = parse(await readFile(args.path, 'utf8'), { filename: args.path });
        let code = compileScript(descriptor, { id: name, inlineTemplate: name === 'App.vue' }).content;
        if (name === 'CapturePanel.vue') {
          code = code.replace('export default', 'const component=');
          code += `\nconst actualSetup=component.setup;component.setup=(props,context)=>{
            const state=actualSetup(props,context);globalThis.__idhNavigationCaptures.push({kind:props.kind,state});return()=>null;};
            export default component;`;
        }
        return { contents: code, loader: 'ts', resolveDir: path.dirname(args.path) };
      });
      build.onLoad({ filter: /\.svg$/ }, () => ({ contents: 'export default "fixture.svg"', loader: 'js' }));
    } }], logLevel: 'silent' });
  const globals = ['document', 'location', 'localStorage', 'fetch', '__idhNavigationCaptures'];
  const saved = Object.fromEntries(globals.map(k => [k, globalThis[k]]));
  const savedCreate = URL.createObjectURL, savedRevoke = URL.revokeObjectURL;
  const listeners = new Map(), values = new Map(), blobs = new Map(), downloads = [];
  globalThis.__idhNavigationCaptures = [];
  globalThis.location = { origin: 'http://localhost:18766', hash: '' };
  globalThis.localStorage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)) };
  globalThis.document = { title: '', addEventListener(type, fn) { const set = listeners.get(type) || new Set(); set.add(fn); listeners.set(type, set); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); }, getElementById: () => null, querySelector: () => null,
    body: { appendChild() {} }, createElement: () => ({ href: '', download: '', click() { downloads.push({ name: this.download, blob: blobs.get(this.href) }); }, remove() {} }) };
  URL.createObjectURL = blob => { const url = 'blob:navigation-' + blobs.size; blobs.set(url, blob); return url; }; URL.revokeObjectURL = () => {};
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
  const element = (type, text = '') => ({ type, text, parent: null, children: [], props: {} });
  const remove = node => { if (node.parent) { const i = node.parent.children.indexOf(node); if (i >= 0) node.parent.children.splice(i, 1); node.parent = null; } };
  let app;
  try {
    const m = await import(pathToFileURL(output));
    const renderer = m.createRenderer({
      createElement: type => element(type), createText: text => element('text', text), createComment: text => element('comment', text),
      insert(node, parent, anchor = null) { remove(node); const index = anchor ? parent.children.indexOf(anchor) : -1;
        if (index < 0) parent.children.push(node); else parent.children.splice(index, 0, node); node.parent = parent; },
      remove, parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] || null,
      setText(node, text) { node.text = text; }, setElementText(node, text) { node.children = []; node.text = text; },
      patchProp(node, key, _old, value) { node.props[key] = value; },
    });
    m.store.selectedDeviceKey = 'device-a'; m.store.chosenPkg = 'com.fixture'; m.store.view = 'nt';
    m.store.devices = [{ key: 'device-a', id: 'device-a', address: 'device-a', label: 'Fixture', online: true, selected: true }];
    m.store.apps = [{ bundleId: 'com.fixture', name: 'Fixture', running: true }]; m.store.capItems = [navigationRecord(1)];
    app = renderer.createApp(m.App);
    const slot = { inheritAttrs: false, setup: (_, context) => () => context.slots.default?.() };
    for (const name of ['n-config-provider', 'n-message-provider', 'n-tooltip', 'n-button', 'n-icon', 'n-select', 'n-dropdown', 'n-modal', 'n-space']) app.component(name, slot);
    app.mount(element('root')); await m.nextTick();
    const current = kind => globalThis.__idhNavigationCaptures.filter(c => c.kind === kind).at(-1)?.state;
    await action({ m, current, downloads, captures: globalThis.__idhNavigationCaptures, listeners,
      unmount: () => { app.unmount(); app = null; } });
  } finally {
    if(fetchDescriptor)Object.defineProperty(globalThis,'fetch',fetchDescriptor);else delete globalThis.fetch;
    if(oldHealthFixture===undefined)delete globalThis.__idhHistoryHealthFixture;else globalThis.__idhHistoryHealthFixture=oldHealthFixture;
    app?.unmount();
    for (const key of globals) { if (saved[key] === undefined) delete globalThis[key]; else globalThis[key] = saved[key]; }
    URL.createObjectURL = savedCreate; URL.revokeObjectURL = savedRevoke;
    await rm(temporary, { recursive: true, force: true });
  }
}
