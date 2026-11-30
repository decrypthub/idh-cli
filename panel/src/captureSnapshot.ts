/** Freeze incoming records, not the user's search/filter operations. null and [] differ. */
export function captureSource<T>(live: T[], frozen: T[] | null, historical: T[] | null): T[] {
  return historical ?? frozen ?? live;
}

/** Snapshot before filtering so users can change queries while the feed is paused. */
export function freezeRecords<T extends object>(records: T[]): T[] {
  return records.map(record => ({ ...record }));
}

/** Pagination follows the raw page even when a local filter finds no matches. */
export function oldestSequence(records: { seq: number }[]): number | undefined {
  return records.reduce<number | undefined>((oldest, record) =>
    oldest == null ? record.seq : Math.min(oldest, record.seq), undefined);
}
