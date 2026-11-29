export interface ReadingRow { seq: number; top: number; bottom: number }
export interface ReadingPosition { seq: number | null; offset: number; scrollTop: number; atTop: boolean; rowHeight?: number }

/** Capture a visible record, not an array index that shifts when new events arrive. */
export function rememberReadingPosition(scrollTop: number, viewportTop: number, viewportBottom: number, rows: ReadingRow[]): ReadingPosition {
  const top = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  const first = rows.find(r => Number.isSafeInteger(r.seq) && r.seq > 0 && Number.isFinite(r.top) && Number.isFinite(r.bottom) && r.bottom > r.top
    && r.bottom > viewportTop && r.top < viewportBottom);
  return { seq: first?.seq ?? null, offset: first ? first.top - viewportTop : 0, scrollTop: top, atTop: top <= 2,
    ...(first ? { rowHeight: first.bottom - first.top } : {}) };
}

/** A missing/evicted record has only a best-effort absolute fallback; never invent its position. */
export function restoredReadingTop(anchor: ReadingPosition, currentScrollTop: number, viewportTop: number, rowTop?: number, rowHeight?: number): number {
  if (anchor.atTop) return 0;
  if (anchor.seq !== null && Number.isFinite(rowTop) && Number.isFinite(currentScrollTop) && Number.isFinite(viewportTop)) {
    // Responsive rows can shrink below the old negative offset. Preserve the position within
    // the same record rather than pushing that record completely above the visible viewport.
    let offset = anchor.offset;
    if (offset < 0 && anchor.rowHeight && anchor.rowHeight > 0 && rowHeight && rowHeight > 0)
      offset = Math.max(offset * rowHeight / anchor.rowHeight, -Math.max(0, rowHeight - 2));
    return Math.max(0, currentScrollTop + rowTop! - viewportTop - offset);
  }
  return Math.max(0, anchor.scrollTop);
}
