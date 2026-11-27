import type { DhEvent } from './api';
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
export function assertExportCurrent(signal: AbortSignal | undefined, current: () => boolean) {
  if (signal?.aborted) throw new DOMException(String(signal.reason || 'cancelled'), 'AbortError');
  if (!current()) throw new DOMException('target_changed', 'AbortError');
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
