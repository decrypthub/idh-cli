import type { DhEvent, EventsReply } from './api';
import type { EventBoard, EventFilterSnapshot } from './eventQuery';
export type ExportScope = 'current-page' | 'loaded-matches' | 'archive-matches' | 'app-archive';
export interface ExportSource {
  connectionId: string; address: string; label: string; identitySource: string;
  bundleId: string; appName: string; board: EventBoard; clientOrigin: string;
}
export interface ExportSelection {
  scope: ExportScope; sourceMode: 'live-buffer' | 'paused-buffer' | 'history-page' | 'archive-read';
  pageNumber: number; pageSize: number; beforeSeq: number | null; selectedEventSeq: number | null;
  requestedAt: string; filtersApplied: boolean;
}
export interface ArchiveCoverage {
  reachedOldestAvailable: boolean; atomicSnapshot: false; firstPageHighWaterSeq: number | null;
  scannedRecords: number; scannedBytes: number; pages: number; readStartedAt: string; readFinishedAt: string;
}
export interface ArchiveBudget { maxPages: number; maxRecords: number; maxBytes: number; maxMs: number }
export const ARCHIVE_BUDGET: ArchiveBudget = { maxPages: 200, maxRecords: 40000, maxBytes: 128 * 1024 * 1024, maxMs: 120000 };
export class ExportReadError extends Error {}
export function copyExportRecords<T>(records: T[]): T[] { return JSON.parse(JSON.stringify(records)) as T[]; }
function safeSeq(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }
export function assertExportCurrent(signal: AbortSignal | undefined, current: () => boolean) {
  if (signal?.aborted) throw new DOMException(String(signal.reason || 'cancelled'), 'AbortError');
  if (!current()) throw new DOMException('target_changed', 'AbortError');
}
/** Exhaust exclusive-before pages of the currently available archive. Not a database snapshot. */
export async function readAvailableArchive(options: {
  readPage: (before: number | undefined) => Promise<EventsReply>;
  matches: (record: DhEvent) => boolean; current: () => boolean; signal?: AbortSignal;
  progress?: (value: { pages: number; scanned: number; matched: number }) => void;
  budget?: Partial<ArchiveBudget>; now?: () => number;
}): Promise<{ events: DhEvent[]; coverage: ArchiveCoverage }> {
  const budget = { ...ARCHIVE_BUDGET, ...options.budget }, now = options.now || Date.now, started = now();
  const events: DhEvent[] = [], seen = new Set<number>(); let before: number | undefined;
  let pages = 0, scanned = 0, scannedBytes = 0, highWater: number | null = null;
  while (true) {
    assertExportCurrent(options.signal, options.current);
    if (pages >= budget.maxPages || now() - started > budget.maxMs) throw new ExportReadError('归档读取达到页数或时间预算，未生成完整文件');
    const reply = await options.readPage(before);
    assertExportCurrent(options.signal, options.current);
    if (now() - started > budget.maxMs) throw new ExportReadError('归档读取超时，未生成完整文件');
    if (reply.ok === false || reply.error || !Array.isArray(reply.events)) throw new ExportReadError(reply.error || '设备未返回有效归档页');
    const older = reply.hasOlder;
    if (older !== 0 && older !== 1 && older !== false && older !== true) throw new ExportReadError('设备未提供可确认的分页边界；可改导出当前页');
    const page = reply.events;
    if (page.some(c => !c || !safeSeq(c.seq) || (before !== undefined && c.seq >= before) || seen.has(c.seq)))
      throw new ExportReadError('设备返回重复、越界或不前移的记录，未生成完整文件');
    const pageSeqs = new Set(page.map(c => c.seq));
    if (pageSeqs.size !== page.length) throw new ExportReadError('设备返回重复序号，未生成完整文件');
    scanned += page.length; scannedBytes += new TextEncoder().encode(JSON.stringify(page)).byteLength; pages++;
    if (scanned > budget.maxRecords || scannedBytes > budget.maxBytes) throw new ExportReadError('归档读取达到条数或字节预算，未生成完整文件');
    if (pages === 1) highWater = page.length ? Math.max(...page.map(c => c.seq)) : (safeSeq(reply.latestSeq) ? reply.latestSeq : null);
    for (const record of page) { seen.add(record.seq); if (options.matches(record)) events.push(...copyExportRecords([record])); }
    options.progress?.({ pages, scanned, matched: events.length });
    if (!older) break;
    // Never call an empty filtered result 'the end': the cursor follows RAW rows.
    if (!page.length) throw new ExportReadError('空归档页仍标记有更早记录，无法安全前移，未生成完整文件');
    const next = Math.min(...page.map(c => c.seq));
    if (!safeSeq(next) || before !== undefined && next >= before) throw new ExportReadError('归档游标未前移，未生成完整文件');
    before = next;
  }
  assertExportCurrent(options.signal, options.current);
  return { events: events.sort((a, b) => b.seq - a.seq), coverage: {
    reachedOldestAvailable: true, atomicSnapshot: false, firstPageHighWaterSeq: highWater,
    scannedRecords: scanned, scannedBytes, pages, readStartedAt: new Date(started).toISOString(), readFinishedAt: new Date(now()).toISOString(),
  } };
}
export function exportEnvelope(source: ExportSource, selection: ExportSelection, filters: EventFilterSnapshot,
  records: DhEvent[], coverage: ArchiveCoverage | null, generatedAt = new Date().toISOString()) {
  const events = copyExportRecords(records), seqs = events.map(c => c.seq), times = events.map(c => c.timeMs).filter(Number.isFinite);
  return {
    format: 'idh.events.export', schemaVersion: 1, generatedAt,
    source: { ...source }, selection: { ...selection }, filters: JSON.parse(JSON.stringify(filters)) as EventFilterSnapshot,
    statistics: { records: events.length, firstSeq: seqs.length ? Math.min(...seqs) : null, lastSeq: seqs.length ? Math.max(...seqs) : null,
      earliestTimeMs: times.length ? Math.min(...times) : null, latestTimeMs: times.length ? Math.max(...times) : null },
    coverage: coverage || { reachedOldestAvailable: false, atomicSnapshot: false, note: 'Only the explicitly selected page or loaded matches; not the entire archive.' },
    payload: { representation: 'original fields as returned by idhjd', mayBeTruncated: true,
      note: 'Available archive is retention-limited. Concurrent event updates/deletion may occur during non-atomic cursor reads.' },
    events,
  };
}
export function exportFilename(source: ExportSource, selection: ExportSelection, legacy = false): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 100) || 'unknown';
  if (legacy) return `idh-${source.board}-${clean(source.bundleId)}-filtered.json`;
  let connection = 'connection';
  try { const url = new URL(source.connectionId); connection = clean(url.hostname + '-' + (url.port || (url.protocol === 'https:' ? '443' : '80'))); } catch { /* no invented hardware name */ }
  const stamp = selection.requestedAt.replace(/[^0-9TZ]/g, '');
  return `idh-${selection.scope}-${source.board}-${clean(source.bundleId)}-${connection}-${stamp}.json`;
}
