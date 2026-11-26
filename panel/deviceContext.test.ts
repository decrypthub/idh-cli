import test from 'node:test';
import assert from 'node:assert/strict';
import { api, setDeviceContext, getCaptureSettings, saveCaptureSettings, appIconUrl, fsDownloadUrl, dumpImageUrl, getDevices } from './src/api.ts';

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
    await getCaptureSettings('com.fixture', 'device-a');
    await saveCaptureSettings('com.fixture', 'device-a', 'r1', { schemaVersion: 1, groups: {}, digests: {} });
    await getDevices();
    assert.deepEqual(calls.map(c => c.device), ['device-a', 'device-a', 'device-a', null]);
  } finally { globalThis.fetch = saved; setDeviceContext(''); }
});
test('native image and download URLs carry their target without changing tool arguments', () => {
  setDeviceContext('http://localhost:1/api/mcp');
  for (const path of [appIconUrl('com.fixture'), fsDownloadUrl('com.fixture', 'a & b.txt'), dumpImageUrl('com.fixture', 'a&b')]) {
    const url = new URL(path, 'http://panel');
    assert.equal(url.searchParams.get('__idhDevice'), 'http://localhost:1/api/mcp');
  }
  assert.equal(new URL(fsDownloadUrl('com.fixture', 'a & b.txt'), 'http://panel').searchParams.get('path'), 'a & b.txt');
  setDeviceContext('');
});
