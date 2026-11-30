import { readSharedArchive } from './src/sharedArchive.ts';
import { archiveResponse } from './archiveStreamFixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DhEvent } from './src/api.ts';
import { getEvents, setDeviceContext } from './src/api.ts';
import { networkFacts, eventMatcher, eventFilterError, type EventFilterSnapshot } from './src/eventQuery.ts';
import { exportEnvelope, exportFilename, copyExportRecords, type ExportSource, type ExportSelection } from './src/eventExport.ts';

const record = (seq: number, extra: Partial<DhEvent> = {}): DhEvent => ({ seq, timeMs: seq * 1000, category: 6, kind: 'network',
  algorithm: 'SOCKET', operation: 'connect', detail: 'fd=8 127.0.0.1:8088 result=ok', inputHex: '0041ff', ...extra });
const filter = (extra: Partial<EventFilterSnapshot> = {}): EventFilterSnapshot => ({ board: 'net', q: '', min: null, max: null, category: -2,
  systemKind: 'all', fromMs: null, toMs: null, protocol: '', operation: '', peer: '', hiddenKeys: [], clearedSeqs: [], ...extra });

test('network facts use the exact native HTTP, socket and DNS metadata, never body URLs', () => {
  const http = networkFacts(record(1, { algorithm: 'HTTP', operation: 'GET', detail: 'GET https://user:secret@Example.test:443/path\nAccept: */*' }));
  assert.deepEqual(http, { channel: 'http-family', scheme: 'https', host: 'example.test', peer: 'example.test:443' });
  assert.deepEqual(networkFacts(record(2)).peer, '127.0.0.1:8088');
  assert.equal(networkFacts(record(3, { detail: 'fd=9 [::1]:443 result=ok' })).peer, '[::1]:443');
  assert.equal(networkFacts(record(4, { algorithm: 'DNS', operation: 'resolve', detail: 'Example.test https rc=0' })).host, 'example.test');
  assert.equal(networkFacts(record(5, { algorithm: 'DNS', detail: 'localhost rc=-2' })).host, 'localhost');
  assert.equal(networkFacts(record(6, { algorithm: 'DNS', detail: 'example.test https' })).host, null);
  assert.equal(networkFacts(record(7, { detail: 'fd=8 len=42', preview: 'https://not-a-peer.test/' })).host, null);
});

test('native TLS SNI has a trailing host, other TLS/WS events honestly have unknown peers', () => {
  assert.equal(networkFacts(record(1, { algorithm: 'TLS', operation: 'sni', detail: 'fd=8 example.test' })).host, 'example.test');
  assert.equal(networkFacts(record(2, { algorithm: 'TLS', operation: 'sni', detail: 'fd=8 1.2.3.4:443 example.test' })).host, 'example.test');
  assert.equal(networkFacts(record(3, { algorithm: 'TLS-NW', operation: 'sni', detail: 'conn=0x123 example.test' })).host, 'example.test');
  assert.equal(networkFacts(record(4, { algorithm: 'TLS-ST', operation: 'recv', detail: 'ctx=0x123 len=16' })).host, null);
  assert.equal(networkFacts(record(5, { algorithm: 'WS', operation: 'send', detail: 'ws kind=text len=12' })).channel, 'websocket');
  assert.equal(networkFacts(record(5, { algorithm: 'WS', operation: 'send', detail: 'ws kind=text len=12' })).host, null);
  assert.equal(networkFacts(record(6, { algorithm: 'TLS-UNKNOWN' })).channel, 'unknown');
});

test('clipped authority and SNI metadata never pretend a partial hostname is complete', () => {
  assert.equal(networkFacts(record(1, { algorithm: 'HTTP', detail: 'GET https://clipped-host.test' })).host, null);
  assert.equal(networkFacts(record(2, { algorithm: 'HTTP', detail: 'GET https://complete.test\n' })).host, 'complete.test');
  assert.equal(networkFacts(record(3, { algorithm: 'TLS', operation: 'sni', detail: 'fd=8 ' + 'a'.repeat(215) })).host, null);
  assert.equal(networkFacts(record(4, { category: 0, algorithm: 'HTTP', detail: 'GET https://example.test/\n' })).host, null);
});

test('combined network filters retain original fields and exact operation semantics', () => {
  const data = [record(1), record(2, { operation: 'send' }), record(3, { algorithm: 'HTTP', operation: 'GET', detail: 'GET https://example.test/x\n' })];
  const before = JSON.stringify(data);
  assert.deepEqual(data.filter(eventMatcher(filter({ protocol: 'socket', operation: 'connect', peer: '127.0.0.1:8088' }))).map(c => c.seq), [1]);
  assert.deepEqual(data.filter(eventMatcher(filter({ protocol: 'https', operation: 'GET', peer: 'EXAMPLE' }))).map(c => c.seq), [3]);
  assert.deepEqual(data.filter(eventMatcher(filter({ operation: 'get' }))), []);
  assert.equal(JSON.stringify(data), before);
});

test('query, time, size, explicit clears and malformed ranges use one frozen predicate', () => {
  const data = [record(1, { inLen: 10 }), record(2, { inLen: 20 })];
  assert.deepEqual(data.filter(eventMatcher(filter({ q: '#2' }))).map(c => c.seq), [2]);
  assert.deepEqual(data.filter(eventMatcher(filter({ fromMs: 1000, toMs: 2000, min: 20, max: 20 }))).map(c => c.seq), [2]);
  assert.deepEqual(data.filter(eventMatcher(filter({ clearedSeqs: [1, 2] }))), []);
  assert.match(eventFilterError(filter({ min: 2, max: 1 })), /最小/);
  assert.match(eventFilterError(filter({ fromMs: 2, toMs: 1 })), /开始/);
  assert.deepEqual(data.filter(eventMatcher(filter({ fromMs: 2, toMs: 1 }))), []);
});

test('snapshot hidden rules and crypto aliases work without mutating records', () => {
  const digest = record(1, { category: 0, algorithm: 'MD5' });
  const snapshot = filter({ board: 'crypto', hiddenKeys: ['algo:digest:MD5'] });
  assert.equal(eventMatcher(snapshot)(digest), false);
  assert.equal(eventMatcher(snapshot, false)(digest), true);
  assert.equal(eventMatcher(filter({ board: 'crypto', q: 'alias' }), true, () => 'alias')(digest), true);
});

const shared = (extra: Partial<Parameters<typeof readSharedArchive>[0]> = {}) => readSharedArchive({
  bundleId: 'com.fixture', deviceId: 'device-a', current: () => true, matches: () => true,
  fetcher: async () => archiveResponse([[]]), ...extra,
});

test('shared archive consumes one pinned application request and follows raw stream pages despite client-filtered empty pages', async () => {
  let requests = 0;
  const result = await shared({ matches: c => c.seq === 201 || c.seq === 1, fetcher: async (url, init) => {
    requests++; assert.equal(String(url), '/api/apps/com.fixture/export'); assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('X-IDH-Device'), 'device-a');
    return archiveResponse([[record(201)], [record(200), record(199)], [record(1)]]);
  } });
  assert.equal(requests, 1); assert.deepEqual(result.events.map(c => c.seq), [201, 1]);
  assert.equal(result.coverage.scannedRecords, 4); assert.equal(result.coverage.pages, 3);
  assert.equal(result.coverage.firstPageHighWaterSeq, 201); assert.equal(result.coverage.atomicSnapshot, false);
});

test('shared stream boundary counts 0,1,199,200,201 preserve the explicit server completeness marker', async () => {
  for (const count of [0, 1, 199, 200, 201]) {
    const data = Array.from({ length: count }, (_, i) => record(count - i)); const pages = [];
    for (let i = 0; i < count || i === 0; i += 200) pages.push(data.slice(i, i + 200));
    const result = await shared({ fetcher: async () => archiveResponse(pages) });
    assert.equal(result.events.length, count); assert.equal(result.coverage.pages, count > 200 ? 2 : 1);
    assert.equal(result.coverage.reachedOldestAvailable, true);
  }
});

test('invalid, duplicate, non-progressing and incomplete stream results fail without a partial export', async () => {
  for (const pages of [[[record(1), record(1)]], [[record(0)]], [[record(1.5)]], [[record(2)], [record(2)]]])
    await assert.rejects(shared({ fetcher: async () => archiveResponse(pages) }));
  for (const end of [[], [{ type: 'error', error: 'device_failed', message: 'offline fixture' }], [{ type: 'complete', coverage: {} }]])
    await assert.rejects(shared({ fetcher: async () => archiveResponse([[record(1)]], { end }) }));
  await assert.rejects(shared({ fetcher: async () => Response.json({ events: [record(1)], hasOlder: 0 }) }), /数据流/);
});

test('page, record, byte and elapsed-time budgets cannot sign a partial stream complete', async () => {
  for (const budget of [{ maxPages: 1 }, { maxRecords: 0 }, { maxBytes: 1 }])
    await assert.rejects(shared({ budget, fetcher: async () => archiveResponse([[record(2)], [record(1)]]) }), /预算/);
  let clock = 0;
  await assert.rejects(shared({ now: () => clock, budget: { maxMs: 10 }, fetcher: async () => { clock = 11; return archiveResponse([[]]); } }), /超时/);
});

test('abort, target invalidation and service errors prevent any stream result', async () => {
  const controller = new AbortController();
  await assert.rejects(shared({ signal: controller.signal, fetcher: async () => archiveResponse([[record(1)]]), progress: () => controller.abort() }), { name: 'AbortError' });
  let active = true;
  await assert.rejects(shared({ current: () => active, fetcher: async () => { active = false; return archiveResponse([[record(1)]]); } }), { name: 'AbortError' });
  await assert.rejects(shared({ fetcher: async () => { throw Error('offline'); } }), /offline/);
});

test('UTF8 chunk boundaries and frozen display filtering preserve all original payload fields', async () => {
  const event = record(1, { preview: '订单🙂', inputHex: '0041ff' });
  const bytes = new TextEncoder().encode(await archiveResponse([[event]]).text());
  const response = new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3)); controller.close();
  } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
  const result = await shared({ fetcher: async () => response });
  assert.deepEqual(result.events, [event]); event.preview = 'changed'; assert.equal(result.events[0].preview, '订单🙂');
});

const source: ExportSource = { connectionId: 'https://localhost', address: 'https://localhost', label: '用户别名，不是硬件ID', identitySource: 'connection',
  bundleId: 'com.fixture', appName: 'Fixture', board: 'net', clientOrigin: 'http://localhost:18766' };
const selection: ExportSelection = { scope: 'current-page', sourceMode: 'paused-buffer', pageNumber: 2, pageSize: 200, beforeSeq: 100,
  selectedEventSeq: 2, requestedAt: '2026-11-27T03:00:00.000Z', filtersApplied: true };
test('manifest retains source, frozen query, counts, byte fields and honest non-atomic coverage', () => {
  const data = [record(2), record(1)], f = filter({ peer: '127' });
  const out = exportEnvelope(source, selection, f, data, null, '2026-11-27T03:00:01Z');
  data[0].inputHex = 'changed'; f.hiddenKeys.push('changed');
  assert.equal(out.events[0].inputHex, '0041ff'); assert.deepEqual(out.filters.hiddenKeys, []);
  assert.equal(out.source.identitySource, 'connection'); assert.equal(out.selection.sourceMode, 'paused-buffer');
  assert.deepEqual(out.statistics, { records: 2, firstSeq: 1, lastSeq: 2, earliestTimeMs: 1000, latestTimeMs: 2000 });
  assert.equal(out.coverage.reachedOldestAvailable, false); assert.equal(out.coverage.atomicSnapshot, false);
  assert.equal(out.payload.mayBeTruncated, true);
  assert.deepEqual(exportEnvelope(source, selection, f, [], null).statistics, { records: 0, firstSeq: null, lastSeq: null, earliestTimeMs: null, latestTimeMs: null });
});

test('snapshots are deep copies and filenames retain explicit export scope and connection', () => {
  const data = [{ nested: { hex: '0041ff' } }], copied = copyExportRecords(data); data[0].nested.hex = 'changed';
  assert.equal(copied[0].nested.hex, '0041ff');
  assert.match(exportFilename(source, selection), new RegExp('^idh-' + selection.scope + '-net-com.fixture-'));
  assert.match(exportFilename(source, selection), /localhost-443/);
  assert.ok(!exportFilename(source, selection).includes(source.label));
});

test('actual API pins the initiating device and propagates caller cancellation', async () => {
  const original = globalThis.fetch, controller = new AbortController();
  let observedDevice: string | null = null, observedUrl = '';
  globalThis.fetch = async (input, init) => {
    observedUrl = String(input); observedDevice = new Headers(init?.headers).get('X-IDH-Device');
    return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true }));
  };
  try {
    setDeviceContext('another-window-default');
    const pending = getEvents('com.fixture', { limit: 800, before: 201 }, 'initiating-device', controller.signal);
    controller.abort(); await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(observedDevice, 'initiating-device'); assert.match(observedUrl, /limit=200/); assert.match(observedUrl, /before=201/);
  } finally { globalThis.fetch = original; setDeviceContext(''); }
});
