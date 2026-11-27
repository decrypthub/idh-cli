import test from 'node:test';
import assert from 'node:assert/strict';
import type { DhEvent, EventsReply } from './src/api.ts';
import { getEvents, setDeviceContext } from './src/api.ts';
import { networkFacts, eventMatcher, eventFilterError, type EventFilterSnapshot } from './src/eventQuery.ts';
import { readAvailableArchive, exportEnvelope, exportFilename, copyExportRecords, type ExportSource, type ExportSelection } from './src/eventExport.ts';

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

test('archive cursors follow raw pages even if every record on an intermediate page is filtered', async () => {
  const requests: Array<number | undefined> = [];
  const pages: EventsReply[] = [{ events: [record(201)], hasOlder: 1 },
    { events: [record(200), record(199)], hasOlder: true }, { events: [record(1)], hasOlder: 0 }];
  const result = await readAvailableArchive({ readPage: async before => { requests.push(before); return pages.shift()!; },
    current: () => true, matches: c => c.seq === 201 || c.seq === 1 });
  assert.deepEqual(requests, [undefined, 201, 199]);
  assert.deepEqual(result.events.map(c => c.seq), [201, 1]);
  assert.equal(result.coverage.scannedRecords, 4); assert.equal(result.coverage.pages, 3);
  assert.equal(result.coverage.firstPageHighWaterSeq, 201); assert.equal(result.coverage.atomicSnapshot, false);
  assert.equal(result.coverage.reachedOldestAvailable, true);
});

test('archive boundary cases 0,1,199,200,201 remain complete without a fabricated extra page', async () => {
  for (const count of [0, 1, 199, 200, 201]) {
    const data = Array.from({ length: count }, (_, i) => record(i + 1)); let calls = 0;
    const result = await readAvailableArchive({ current: () => true, matches: () => true, readPage: async before => {
      calls++; const eligible = data.filter(c => before === undefined || c.seq < before).sort((a, b) => b.seq - a.seq);
      return { events: eligible.slice(0, 200).reverse(), hasOlder: eligible.length > 200 ? 1 : 0 };
    } });
    assert.equal(result.events.length, count); assert.equal(calls, Math.max(1, Math.ceil(count / 200)));
    assert.equal(new Set(result.events.map(c => c.seq)).size, count);
  }
});

test('invalid or non-progressing archive replies fail closed rather than return a partial export', async () => {
  for (const reply of [
    { events: [], hasOlder: 1 }, { events: [record(1)] }, { events: [record(1), record(1)], hasOlder: 0 },
    { events: [record(0)], hasOlder: 0 }, { events: [record(1.5)], hasOlder: 0 },
    { events: [], hasOlder: '1' }, { ok: false, error: 'device error', events: [], hasOlder: 0 },
  ]) await assert.rejects(readAvailableArchive({ current: () => true, matches: () => true, readPage: async () => reply as EventsReply }));
  let calls = 0;
  await assert.rejects(readAvailableArchive({ current: () => true, matches: () => true,
    readPage: async () => ({ events: [record(2)], hasOlder: ++calls === 1 ? 1 : 0 }) }), /重复|越界|前移/);
});

test('page, record, byte and elapsed-time budgets do not sign a partial result complete', async () => {
  for (const budget of [{ maxPages: 1 }, { maxRecords: 0 }, { maxBytes: 1 }]) {
    await assert.rejects(readAvailableArchive({ current: () => true, matches: () => true, budget,
      readPage: async () => ({ events: [record(2)], hasOlder: 1 }) }), /预算/);
  }
  let clock = 0;
  await assert.rejects(readAvailableArchive({ current: () => true, matches: () => true, now: () => clock, budget: { maxMs: 10 },
    readPage: async () => { clock = 11; return { events: [], hasOlder: 0 }; } }), /超时/);
});

test('cancellation, target invalidation and failures prevent a result even on the final page', async () => {
  const controller = new AbortController();
  await assert.rejects(readAvailableArchive({ current: () => true, signal: controller.signal, matches: () => true,
    readPage: async () => ({ events: [], hasOlder: 0 }), progress: () => controller.abort() }), { name: 'AbortError' });
  let active = true;
  await assert.rejects(readAvailableArchive({ current: () => active, matches: () => true,
    readPage: async () => { active = false; return { events: [record(1)], hasOlder: 0 }; } }), { name: 'AbortError' });
  await assert.rejects(readAvailableArchive({ current: () => true, matches: () => true,
    readPage: async () => { throw Error('offline'); } }), /offline/);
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

test('snapshots are deep copies and legacy array filename remains explicitly compatible', () => {
  const data = [{ nested: { hex: '0041ff' } }], copied = copyExportRecords(data); data[0].nested.hex = 'changed';
  assert.equal(copied[0].nested.hex, '0041ff');
  assert.equal(exportFilename(source, selection, true), 'idh-net-com.fixture-filtered.json');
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
