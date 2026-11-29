import type { DhEvent } from './api';
import { ARCHIVE_BUDGET, ExportReadError, assertExportCurrent, copyExportRecords,
  type ArchiveBudget, type ArchiveCoverage } from './eventExport.ts';

/** Consume the CLI application's bounded archive stream; the browser never owns a pagination loop. */
export async function readSharedArchive(options: {
  bundleId: string; deviceId: string; categories?: number[];
  matches: (record: DhEvent) => boolean; current: () => boolean; signal?: AbortSignal;
  progress?: (value: { pages: number; scanned: number; matched: number }) => void;
  budget?: Partial<ArchiveBudget>; now?: () => number;
  fetcher?: typeof fetch;
}): Promise<{ events: DhEvent[]; coverage: ArchiveCoverage }> {
  const budget = { ...ARCHIVE_BUDGET, ...options.budget }, now = options.now || Date.now, started = now();
  const controller = new AbortController(), onAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) onAbort(); else options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException('归档读取超时', 'TimeoutError')), budget.maxMs);
  const current = () => { assertExportCurrent(controller.signal, options.current); if (now() - started > budget.maxMs) throw new ExportReadError('归档读取超时，未生成完整文件'); };
  const events: DhEvent[] = [], seen = new Set<number>();
  const seq = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  let pages = 0, scanned = 0, scannedBytes = 0, previousMinimum: number | null = null;
  let highWater: number | null = null, coverage: ArchiveCoverage | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const decode = new TextDecoder('utf-8', { fatal: true }), encode = new TextEncoder(); let pending = '';
  function frame(line: string) {
    current();
    if (!line.trim()) return;
    if (coverage) throw new ExportReadError('完成标记后还有归档数据，未生成文件');
    const value = JSON.parse(line);
    if (value?.type === 'error') throw new ExportReadError(typeof value.message === 'string' ? value.message : typeof value.error === 'string' ? value.error : '归档服务读取失败');
    if (value?.type === 'page') {
      if (!Array.isArray(value.events) || value.events.some((event: DhEvent) => !event || !seq(event.seq) || seen.has(event.seq) || previousMinimum !== null && event.seq >= previousMinimum))
        throw new ExportReadError('归档流包含重复、越界或无效序号，未生成文件');
      const page: DhEvent[] = value.events, unique = new Set(page.map(event => event.seq));
      if (unique.size !== page.length) throw new ExportReadError('归档流包含重复序号，未生成文件');
      pages++; scanned += page.length; scannedBytes += encode.encode(JSON.stringify(page)).byteLength;
      if (pages > budget.maxPages || scanned > budget.maxRecords || scannedBytes > budget.maxBytes) throw new ExportReadError('归档读取达到预算，未生成完整文件');
      if (value.pages !== pages || value.scanned !== scanned) throw new ExportReadError('归档流进度不一致，未生成文件');
      if (pages === 1 && page.length) highWater = Math.max(...page.map(event => event.seq));
      if (page.length) previousMinimum = Math.min(...page.map(event => event.seq));
      for (const event of page) { seen.add(event.seq); if (options.matches(event)) events.push(...copyExportRecords([event])); }
      options.progress?.({ pages, scanned, matched: events.length });
      return;
    }
    if (value?.type !== 'complete') throw new ExportReadError('归档流返回未知消息，未生成文件');
    const c = value.coverage;
    if (!c || c.reachedOldestAvailable !== true || c.atomicSnapshot !== false || c.pages !== pages || c.scannedRecords !== scanned
      || !Number.isSafeInteger(c.scannedBytes) || c.scannedBytes < 0 || c.scannedBytes > budget.maxBytes
      || highWater !== null && c.firstPageHighWaterSeq !== highWater
      || c.firstPageHighWaterSeq !== null && !seq(c.firstPageHighWaterSeq)
      || !Number.isFinite(Date.parse(c.readStartedAt)) || !Number.isFinite(Date.parse(c.readFinishedAt)))
      throw new ExportReadError('归档完整性标记无效，未生成文件');
    coverage = { ...c };
  }
  try {
    current();
    if (!options.deviceId || !options.bundleId) throw new ExportReadError('请先选择设备和应用');
    const response = await (options.fetcher || fetch)(`/api/apps/${encodeURIComponent(options.bundleId)}/export`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-IDH-Device': options.deviceId },
      body: JSON.stringify(options.categories ? { categories: options.categories } : {}), signal: controller.signal, cache: 'no-store',
    });
    current();
    if (!response.ok) {
      let detail = ''; try { const body = await response.json(); detail = typeof body.error === 'string' ? body.error : ''; } catch { /* a failed HTTP response need not be JSON */ }
      throw new ExportReadError(detail || `归档读取失败：HTTP ${response.status}`);
    }
    if (!response.headers.get('content-type')?.toLowerCase().includes('application/x-ndjson') || !response.body) throw new ExportReadError('归档服务未返回可验证的数据流');
    reader = response.body.getReader();
    while (true) {
      current(); const chunk = await reader.read(); current();
      pending += decode.decode(chunk.value, { stream: !chunk.done });
      let newline: number;
      while ((newline = pending.indexOf('\n')) >= 0) { const line = pending.slice(0, newline); pending = pending.slice(newline + 1); if (encode.encode(line).byteLength > 4 * 1024 * 1024 + 16384) throw new ExportReadError('归档页超过传输预算'); frame(line); }
      if (encode.encode(pending).byteLength > 4 * 1024 * 1024 + 16384) throw new ExportReadError('归档页超过传输预算');
      if (chunk.done) break;
    }
    if (pending.trim()) frame(pending);
    current();
    if (!coverage) throw new ExportReadError('归档流未完成，未生成部分文件');
    return { events: events.sort((a, b) => b.seq - a.seq), coverage };
  } finally {
    controller.abort(); await reader?.cancel().catch(() => {}); reader?.releaseLock();
    clearTimeout(timer); options.signal?.removeEventListener('abort', onAbort);
  }
}
