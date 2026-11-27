import test from 'node:test';
import assert from 'node:assert/strict';
import { api, setDeviceContext, getAppSettings, saveAppSettings, appIconUrl, fsDownloadUrl, dumpImageUrl, dumpDownloadUrl, ProcessToolSourceError, getDevices } from './src/api.ts';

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
  setDeviceContext('http://localhost:1/api/mcp');
  for (const path of [appIconUrl('com.fixture'), fsDownloadUrl('com.fixture', 'a & b.txt')]) {
    const url = new URL(path, 'http://panel');
    assert.equal(url.searchParams.get('__idhDevice'), 'http://localhost:1/api/mcp');
  }
  assert.equal(new URL(fsDownloadUrl('com.fixture', 'a & b.txt'), 'http://panel').searchParams.get('path'), 'a & b.txt');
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
