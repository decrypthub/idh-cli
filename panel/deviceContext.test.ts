import test from 'node:test';
import assert from 'node:assert/strict';
import { api, setDeviceContext, getAppSettings, saveAppSettings, appIconUrl, fsList, fsPreview, fsDownloadUrl, dumpImageUrl, dumpDownloadUrl, ProcessToolSourceError, getDevices } from './src/api.ts';

test('fetch captures its window target while explicit capture targets take precedence', async () => {
  const saved = globalThis.fetch;
  const calls: Array<{ path: string; device: string | null }> = [];
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    calls.push({ path, device: new Headers(init?.headers).get('X-IDH-Device') });
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    setDeviceContext('device-a');
    const first = api('/api/apps');
    setDeviceContext('device-b');
    await first;
    await getAppSettings('com.fixture', 'device-a');
    await saveAppSettings('com.fixture', 'device-a', 'r1', {} as any, []);
    await getDevices();
    assert.deepEqual(calls.map(c => c.device), ['device-a', 'device-a', 'device-a', null]);
  } finally { globalThis.fetch = saved; setDeviceContext(''); }
});
test('native image and download URLs carry their target without changing tool arguments', () => {
  setDeviceContext('http://localhost:1/api/device');
  for (const path of [appIconUrl('com.fixture'), fsDownloadUrl('com.fixture', 'a & b.txt', 'http://localhost:1/api/device')]) {
    const url = new URL(path, 'http://panel');
    assert.equal(url.searchParams.get('__idhDevice'), 'http://localhost:1/api/device');
  }
  assert.equal(new URL(fsDownloadUrl('com.fixture', 'a & b.txt', 'http://localhost:1/api/device'), 'http://panel').searchParams.get('path'), 'a & b.txt');
  setDeviceContext('');
});

test('Dump native downloads require explicit artifact device and process generation, not the window default', () => {
  setDeviceContext('device-b');
  try {
    const target = { deviceId: 'device-a', processGeneration: 'generation-a', pid: 101 };
    const image = new URL(dumpImageUrl('com.fixture', 'a&b', target), 'http://panel');
    const artifact = new URL(dumpDownloadUrl('com.fixture', 'ipa', target), 'http://panel');
    for (const url of [image, artifact]) {
      assert.equal(url.searchParams.get('__idhDevice'), 'device-a');
      assert.equal(url.searchParams.get('processGeneration'), 'generation-a');
    }
    assert.equal(image.searchParams.get('name'), 'a&b');
    assert.equal(artifact.searchParams.get('kind'), 'ipa');
    assert.throws(() => dumpImageUrl('com.fixture', 'a&b', undefined as any), ProcessToolSourceError);
  } finally { setDeviceContext(''); }
});

test('FS helpers require and preserve explicit source device/path and caller abort, never a window fallback', async () => {
  const saved = globalThis.fetch, calls: Array<{path: string; device: string | null; signal?: AbortSignal | null}> = [];
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    calls.push({path, device: new Headers(init?.headers).get('X-IDH-Device'), signal: init?.signal});
    return Response.json({path: 'Documents/a & b.txt', entries: [], text: 'source-a'}, {headers: {'X-IDH-Process-Generation': 'generation-a', 'X-IDH-Process-Pid': '101'}});
  }) as typeof fetch;
  try {
    setDeviceContext('device-b'); const controller = new AbortController();
    const options = {signal: controller.signal, processGeneration: 'generation-a', processPid: 101};
    await fsList('com.fixture', 'Documents', 'device-a', options);
    await fsPreview('com.fixture', 'Documents/a + % & 中文.txt', 'device-a', options);
    const url = new URL(fsDownloadUrl('com.fixture', 'Documents/a + % & 中文.txt', 'device-a', options), 'http://panel');
    assert.deepEqual(calls.map(call => call.device), ['device-a', 'device-a']);
    assert.ok(calls.every(call => call.signal instanceof AbortSignal));
    assert.equal(url.searchParams.get('__idhDevice'), 'device-a'); assert.equal(url.searchParams.get('path'), 'Documents/a + % & 中文.txt');
    for (const path of [calls[1].path, url.href]) {
      const query = path.split('?')[1].split('&');
      // Agent uses percent-decoding, not application/x-www-form-urlencoded '+' decoding.
      assert.equal(decodeURIComponent(query.find(part => part.startsWith('path='))!.slice(5)), 'Documents/a + % & 中文.txt');
      assert.ok(query.includes('processGeneration=generation-a'));
    }
    assert.throws(() => fsDownloadUrl('com.fixture', 'a', undefined as any), /来源设备尚未确认/);
    assert.throws(() => fsList('com.fixture', '', ''), /来源设备尚未确认/);
  } finally { globalThis.fetch = saved; setDeviceContext(''); }
});
