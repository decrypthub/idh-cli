import { shallowReactive } from 'vue';
import type { DhEvent } from './api';
import { eventMatcher, type EventBoard, type EventFilterSnapshot } from './eventQuery';
import { isToolRelatedProbe } from './toolProbes';

export const CAPTURE_BOARDS = { cc: 'crypto', sy: 'system', nt: 'net', kc: 'keychain' } as const;
export interface CaptureCount {
  device: string; app: string; visible: number; loaded: number;
  paused: boolean; historical: boolean; filtered: boolean;
}
type CountReader = () => CaptureCount;
// KeepAlive boards retain their own query and timeline. Read their actual computed
// result instead of re-counting the independent, moving live store buffer.
const readers = shallowReactive<Partial<Record<EventBoard, CountReader>>>({});
export function registerCaptureCount(board: EventBoard, read: CountReader): () => void {
  readers[board] = read;
  return () => { if (readers[board] === read) delete readers[board]; };
}

export function captureCountFor(board: EventBoard, device: string, app: string, records: DhEvent[], hidden: Set<string>): CaptureCount {
  const current = readers[board]?.();
  if (current?.device === device && current.app === app) return current;
  // An unopened board has no local query, pause or history window yet. Its
  // default must still honor display rules and the same content-based folding.
  const filter: EventFilterSnapshot = { board, q: '', min: null, max: null, category: -2,
    systemKind: 'all', fromMs: null, toMs: null, protocol: '', operation: '', peer: '', hiddenKeys: [], clearedSeqs: [] };
  const loaded = app ? records.filter(eventMatcher(filter)) : [];
  const visible = loaded.filter(eventMatcher({ ...filter, hiddenKeys: [...hidden] })).filter(c => !isToolRelatedProbe(c));
  return { device, app, loaded: loaded.length, visible: visible.length, paused: false, historical: false, filtered: false };
}

export function captureCountTitle(count: CaptureCount): string {
  return [`当前列表可见 ${count.visible} 条`, count.filtered ? '筛选中' : '',
    count.paused ? '刷新已暂停' : '', count.historical ? '已加载历史窗口' : '',
    count.loaded !== count.visible ? `原始已加载 ${count.loaded} 条` : '', '非全部归档'].filter(Boolean).join(' · ');
}
