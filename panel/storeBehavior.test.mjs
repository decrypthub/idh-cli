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
// Only this test's verified mkdtemp child is removed.
test.after(async () => { assert.equal(path.dirname(temporary), path.resolve(os.tmpdir())); assert.ok(path.basename(temporary).startsWith('idh-display-store-')); await rm(temporary, { recursive: true, force: true }); });
