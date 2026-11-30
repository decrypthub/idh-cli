export function archiveResponse(pages, options = {}) {
  let scanned = 0, scannedBytes = 0;
  const frames = pages.map((events, index) => {
    scanned += events.length; scannedBytes += new TextEncoder().encode(JSON.stringify(events)).byteLength;
    return { type: 'page', events, pages: index + 1, scanned };
  });
  const high = pages[0]?.length ? Math.max(...pages[0].map(event => event.seq)) : null;
  const coverage = { reachedOldestAvailable: true, atomicSnapshot: false, firstPageHighWaterSeq: high,
    scannedRecords: scanned, scannedBytes, pages: pages.length, readStartedAt: '2026-11-28T00:00:00Z', readFinishedAt: '2026-11-28T00:00:01Z', ...options.coverage };
  frames.push(...(options.end || [{ type: 'complete', coverage }]));
  return new Response(frames.map(frame => JSON.stringify(frame)).join('\n') + '\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
}
