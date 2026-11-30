import type { DhEvent } from './api';
export const TIMELINE_BUDGET = { maxRecords: 8000, maxBytes: 32 * 1024 * 1024, maxPages: 200, maxMs: 120000 };
/** Atomic merge: budget or malformed data never evicts the reader's existing rows. */
export function mergeTimeline(current: DhEvent[], incoming: DhEvent[]) {
  const records = new Map<number, DhEvent>();
  for (const row of [...current, ...incoming]) {
    if (!Number.isSafeInteger(row.seq) || row.seq <= 0) throw Error('时间线记录序号无效，未修改已加载记录');
    records.set(row.seq, row);
  }
  if (records.size > TIMELINE_BUDGET.maxRecords) throw Error('已达到本机时间线 8000 条上限，已加载记录保持不变；可用归档导出，或跳到最新退出历史窗口');
  const result = [...records.values()].sort((a,b) => a.seq - b.seq);
  const bytes = new TextEncoder().encode(JSON.stringify(result)).byteLength;
  if (bytes > TIMELINE_BUDGET.maxBytes) throw Error('已达到本机时间线 32 MiB 上限，已加载记录保持不变；请使用归档导出');
  return result;
}
