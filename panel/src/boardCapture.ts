import { getAppSettings, saveAppSettings, type AppSettings, type AppSettingsSnapshot } from './api';
import { copySettings, settingsChanges, validateSettings } from './captureSettings';

export type CaptureBoard = 'crypto' | 'system' | 'net' | 'keychain';
export const BOARD_LABEL: Record<CaptureBoard, string> = { crypto: '加解密', system: '系统', net: '网络', keychain: 'Keychain' };
// Native dh_capture.h / DHCaptureCatalogue IDs, not Android family masks.
export const BOARD_GROUPS: Record<CaptureBoard, readonly string[]> = {
  crypto: ['DIGEST', 'HMAC', 'SYMMETRIC', 'ASYMMETRIC', 'KDF', 'EVP'],
  system: ['FILE_OPEN', 'FILE_WRITE', 'FILE_READ', 'FILE_MMAP', 'FILE_UNLINK', 'FILE_RENAME', 'SYS_DLOPEN', 'SYS_DLSYM', 'ENV_PROBE'],
  net: ['NETWORK'], keychain: ['KEYCHAIN'],
};
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const generations = (snapshot: AppSettingsSnapshot) => [...snapshot.processGenerations].sort();
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

export interface PausedBoard {
  deviceId: string;
  bundleId: string;
  board: CaptureBoard;
  revision: string;
  processGenerations: string[];
  settings: AppSettings;
  catalogue: string;
  parents: Record<string, boolean>;
  persistence?: 'session' | 'memory';
}
export interface BoardState {
  checked: boolean; partial: boolean; disabled: boolean; label: string; hint: string;
}
export interface BoardContext { deviceId?: string; loading?: boolean; offline?: boolean; error?: string; dirty?: boolean; editing?: boolean }
const unavailable = (label: string, hint: string, checked = false): BoardState => ({ checked, partial: false, disabled: true, label, hint });

function checkSnapshot(snapshot: AppSettingsSnapshot, board: CaptureBoard) {
  if (snapshot.ok !== true || typeof snapshot.revision !== 'string' || !snapshot.revision || !snapshot.bundleId)
    throw new Error('设备未提供有效的应用配置回执');
  validateSettings(snapshot.settings, snapshot.catalogue, snapshot.maxDocumentBytes);
  if (BOARD_GROUPS[board].some(id => !snapshot.catalogue.some(group => group.id === id)))
    throw new Error('本板块采集目录不完整，请在设置中核查');
  const ids = snapshot.processGenerations;
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length)
    throw new Error('进程代回执无效');
}

export function pausedBoardMatches(pause: PausedBoard | undefined, snapshot: AppSettingsSnapshot, board: CaptureBoard, deviceId: string): pause is PausedBoard {
  return !!pause && pause.deviceId === deviceId && pause.bundleId === snapshot.bundleId && pause.board === board && pause.revision === snapshot.revision
    && same(pause.processGenerations, generations(snapshot)) && same(pause.settings, snapshot.settings)
    && pause.catalogue === canonical(snapshot.catalogue)
    && BOARD_GROUPS[board].every(id => snapshot.settings.capture.groups[id]?.enabled === false);
}

/** Runtime policy acknowledgement and original-entry readiness are distinct from event hits. */
export function boardCaptureState(snapshot: AppSettingsSnapshot | null, board: CaptureBoard, pause?: PausedBoard, context: BoardContext = {}): BoardState {
  if (context.offline || context.loading || context.error) {
    const last = snapshot ? boardCaptureState(snapshot, board, pause, { deviceId: context.deviceId }).checked : false;
    if (context.offline) return unavailable('连接未确认', '设备离线或连接状态未确认；不会自动切换设备或恢复采集', last);
    if (context.loading) return unavailable('读取中…', '正在读取当前设备、应用与进程的实际配置', last);
    return unavailable('读取失败', context.error!, last);
  }
  if (!snapshot) return unavailable('未连接应用', '选择设备和应用，等待在线引擎确认');
  try { checkSnapshot(snapshot, board); } catch (error) { return unavailable('状态未确认', (error as Error).message); }
  if (!snapshot.processGenerations.length || snapshot.status === 'offline')
    return unavailable('引擎未在线', '当前应用没有在线引擎；已保存配置不代表正在采集');
  if (!Array.isArray(snapshot.processes) || snapshot.processes.some(p => !Number.isSafeInteger(p.pid) || p.pid <= 0)
    || !same(snapshot.processes.map(p => p.processGeneration).sort(), generations(snapshot)))
    return unavailable('进程未确认', '进程集合与回执不一致，请重新读取');
  if (snapshot.status !== 'applied' || snapshot.processes.some(p => p.applied !== true || p.appliedRevision !== snapshot.revision
    || !p.settings || settingsChanges(snapshot.settings, p.settings).length > 0))
    return unavailable('等待引擎确认', '配置已保存，但当前进程尚未确认同一版本和实际设置');
  const selected = snapshot.catalogue.filter(group => BOARD_GROUPS[board].includes(group.id)
    && snapshot.settings.capture.groups[group.id].enabled);
  const methods = [...new Set(selected.flatMap(group => {
    const leaves = group.leaves.filter(leaf => snapshot.settings.capture.groups[group.id].leaves[leaf.id]);
    return leaves.length ? [...leaves.flatMap(leaf => leaf.methods), ...(group.dependencies ?? [])] : [];
  }))];
  let state: BoardState;
  if (!methods.length) {
    state = pausedBoardMatches(pause, snapshot, board, context.deviceId ?? '')
      ? { checked: false, partial: false, disabled: false, label: '已暂停', hint: '恢复本次暂停前的父组选择；细分方法选择保持不变。'
          + (pause.persistence === 'session' ? '停前选择仅保留在本窗口，刷新后仍须核对当前进程和配置' : '仅本次页面可恢复，刷新后请在设置核对') }
      : unavailable('未选择采集', '请在左下设置中选择本板块的 Hook；没有有效停前快照，不会自动全部开启');
  } else {
    if (snapshot.processes.some(p => methods.some(method => typeof p.bindings?.[method] !== 'boolean')))
      return unavailable('入口未确认', '尚无全部已选入口的原函数回执；不能以已保存设置冒充运行状态');
    const ready = snapshot.processes.flatMap(p => methods.map(method => p.bindings[method])).filter(Boolean).length;
    const total = snapshot.processes.length * methods.length;
    state = ready === 0 ? unavailable('入口未就绪', '已选入口尚未就绪，请在设置中核查绑定回执')
      : { checked: true, partial: ready < total, disabled: false, label: ready < total ? '部分就绪' : '已启用',
          hint: `仅控制当前设备、应用的${BOARD_LABEL[board]}采集；${ready}/${total} 个原入口已就绪，不代表已有事件命中` };
  }
  if (context.dirty) return unavailable('有未保存设置', '先保存或放弃当前设备、应用的设置草稿；此开关不会覆盖草稿', state.checked);
  if (context.editing) return unavailable(state.label, '设置窗口打开期间请在设置中修改，关闭后重新读取', state.checked);
  return state;
}

export function planBoardCapture(snapshot: AppSettingsSnapshot, board: CaptureBoard, enabled: boolean, pause?: PausedBoard, deviceId = ''): AppSettings {
  const state = boardCaptureState(snapshot, board, pause, { deviceId });
  if (state.disabled) throw new Error(state.hint);
  if (state.checked === enabled) throw new Error('采集状态已变化，请重新读取后操作');
  const result = copySettings(snapshot.settings);
  if (enabled) {
    if (!pausedBoardMatches(pause, snapshot, board, deviceId)) throw new Error('停前选择已失效，请在设置中重新选择 Hook');
    for (const id of BOARD_GROUPS[board]) result.capture.groups[id].enabled = pause.parents[id];
  } else for (const id of BOARD_GROUPS[board]) result.capture.groups[id].enabled = false;
  return result;
}

export interface BoardTarget { deviceId: string; bundleId: string; board: CaptureBoard }
const pauses = new Map<string, PausedBoard>();
const targetKey = (target: BoardTarget) => `${target.deviceId}\0${target.bundleId}\0${target.board}`;
export const BOARD_PAUSE_SESSION_KEY = 'idh.board-pauses.v1';
export const BOARD_PAUSE_LIMITS = { entries: 16, bytes: 256 * 1024, memoBytes: 64 * 1024 } as const;
let sessionLoaded = false, session: Storage | null = null;
const exact = (value: any, keys: string[]) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const text = (value: unknown, limit: number) => typeof value === 'string' && value.length > 0 && value.length <= limit && !value.includes('\0');
const strings = (value: unknown, limit = 256) => Array.isArray(value) && value.length <= limit
  && new Set(value).size === value.length && value.every(item => text(item, 512));
const storedPause = (pause: PausedBoard) => ({ deviceId: pause.deviceId, bundleId: pause.bundleId, board: pause.board,
  revision: pause.revision, processGenerations: pause.processGenerations, settings: pause.settings, catalogue: pause.catalogue, parents: pause.parents });

/** The session document is untrusted. It never replaces the fresh device snapshot. */
function validStoredPause(value: any): value is PausedBoard {
  try {
    if (!exact(value, ['deviceId','bundleId','board','revision','processGenerations','settings','catalogue','parents'])
      || !text(value.deviceId, 2048) || !text(value.bundleId, 255) || !Object.hasOwn(BOARD_GROUPS, value.board)
      || !text(value.revision, 128) || !strings(value.processGenerations, 32) || !value.processGenerations.length
      || typeof value.catalogue !== 'string' || value.catalogue.length > BOARD_PAUSE_LIMITS.memoBytes
      || new TextEncoder().encode(JSON.stringify(value)).length > BOARD_PAUSE_LIMITS.memoBytes) return false;
    const board = value.board as CaptureBoard, catalogue = JSON.parse(value.catalogue);
    const allGroups = [...new Set(Object.values(BOARD_GROUPS).flat())];
    if (!Array.isArray(catalogue) || catalogue.length !== allGroups.length
      || !same(catalogue.map(group => group?.id).sort(), [...allGroups].sort())) return false;
    for (const group of catalogue) {
      if (Object.keys(group).some(key => !['id','title','methods','leaves','dependencies','bindingEvidence','hotApply'].includes(key))
        || !text(group.title, 256) || !strings(group.methods) || !group.methods.length
        || !Array.isArray(group.leaves) || !group.leaves.length || group.leaves.length > 128
        || new Set(group.leaves.map((leaf: any) => leaf?.id)).size !== group.leaves.length
        || group.leaves.some((leaf: any) => !exact(leaf, ['id','title','methods']) || !text(leaf.id, 128)
          || !text(leaf.title, 256) || !strings(leaf.methods) || !leaf.methods.length)
        || !same([...group.methods].sort(), [...new Set(group.leaves.flatMap((leaf: any) => leaf.methods))].sort())
        || (group.dependencies !== undefined && !strings(group.dependencies, 32))
        || (group.bindingEvidence !== undefined && !text(group.bindingEvidence, 64))
        || (group.hotApply !== undefined && typeof group.hotApply !== 'boolean')) return false;
    }
    validateSettings(value.settings, catalogue);
    return exact(value.parents, [...BOARD_GROUPS[board]]) && Object.values(value.parents).every(flag => typeof flag === 'boolean')
      && BOARD_GROUPS[board].every(id => value.settings.capture.groups[id].enabled === false)
      && BOARD_GROUPS[board].some(id => value.parents[id] && Object.values(value.settings.capture.groups[id].leaves).some(Boolean));
  } catch { return false; }
}

function savePauses() {
  if (!session) { for (const pause of pauses.values()) pause.persistence = 'memory'; return; }
  try {
    let body = JSON.stringify({ version: 1, entries: [...pauses.values()].map(storedPause) });
    while (new TextEncoder().encode(body).length > BOARD_PAUSE_LIMITS.bytes && pauses.size) {
      pauses.delete(pauses.keys().next().value!);
      body = JSON.stringify({ version: 1, entries: [...pauses.values()].map(storedPause) });
    }
    if (pauses.size) {
      session.setItem(BOARD_PAUSE_SESSION_KEY, body);
      if (session.getItem(BOARD_PAUSE_SESSION_KEY) !== body) throw new Error('pause session readback failed');
    } else session.removeItem(BOARD_PAUSE_SESSION_KEY);
    for (const pause of pauses.values()) pause.persistence = 'session';
  } catch { session = null; for (const pause of pauses.values()) pause.persistence = 'memory'; }
}

function loadPauses() {
  if (sessionLoaded) return;
  sessionLoaded = true;
  try {
    session = globalThis.sessionStorage;
    if (!session) return;
    // A newly navigated window may inherit an opener's sessionStorage copy.
    // Only an actual reload imports stored intent; a new navigation clears this key.
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (!navigation?.type) { session = null; return; }
    if (navigation?.type !== 'reload') { session.removeItem(BOARD_PAUSE_SESSION_KEY); return; }
    const raw = session.getItem(BOARD_PAUSE_SESSION_KEY);
    if (raw === null) return;
    if (raw.length > BOARD_PAUSE_LIMITS.bytes || new TextEncoder().encode(raw).length > BOARD_PAUSE_LIMITS.bytes) throw new Error('oversize pause session');
    const document = JSON.parse(raw);
    if (!exact(document, ['version','entries']) || document.version !== 1 || !Array.isArray(document.entries)
      || document.entries.length > BOARD_PAUSE_LIMITS.entries || document.entries.some((entry: unknown) => !validStoredPause(entry))
      || new Set(document.entries.map(targetKey)).size !== document.entries.length) throw new Error('invalid pause session');
    for (const entry of document.entries) pauses.set(targetKey(entry), { ...entry, persistence: 'session' });
  } catch {
    try { session?.removeItem(BOARD_PAUSE_SESSION_KEY); } catch { /* Storage denial has no device-side effect. */ }
    session = null;
  }
}

/** Read-only restoration of intent; neither loading nor validation performs a phone write. */
export function readBoardPause(target: BoardTarget, current?: AppSettingsSnapshot): PausedBoard | undefined {
  loadPauses();
  if (current && pauses.has(targetKey(target))) {
    let valid = false;
    try { valid = pausedBoardMatches(pauses.get(targetKey(target)), current, target.board, target.deviceId); } catch { /* reject invalid current evidence */ }
    if (!valid) { pauses.delete(targetKey(target)); savePauses(); }
  }
  const pause = pauses.get(targetKey(target));
  return pause ? { ...pause, settings: copySettings(pause.settings), parents: { ...pause.parents }, processGenerations: [...pause.processGenerations] } : undefined;
}
export function rememberBoardPause(target: BoardTarget, pause?: PausedBoard) {
  loadPauses();
  const key = targetKey(target);
  if (!pause) { pauses.delete(key); savePauses(); return; }
  if (pause.deviceId !== target.deviceId || pause.bundleId !== target.bundleId || pause.board !== target.board
    || !validStoredPause(storedPause(pause))) throw new Error('停前快照目标或字段不一致');
  if (!pauses.has(key) && pauses.size >= BOARD_PAUSE_LIMITS.entries) pauses.delete(pauses.keys().next().value!);
  pauses.set(key, { ...pause, settings: copySettings(pause.settings), parents: { ...pause.parents }, processGenerations: [...pause.processGenerations] });
  savePauses();
}
interface Dependencies {
  read: typeof getAppSettings; write: typeof saveAppSettings;
  current: () => boolean; hasDraft: () => boolean;
}
/** Re-read before a CAS write; neither target changes nor failed writes trigger automatic retries. */
export async function setBoardCapture(target: BoardTarget, observed: AppSettingsSnapshot, enabled: boolean, pause?: PausedBoard,
  dependencies: Partial<Dependencies> = {}) {
  const deps: Dependencies = { read: getAppSettings, write: saveAppSettings, current: () => true, hasDraft: () => false, ...dependencies };
  const guard = () => { if (!deps.current()) throw new Error('设备或应用已切换，旧操作不会回写新目标');
    if (deps.hasDraft()) throw new Error('当前应用有未保存设置，采集开关未覆盖草稿'); };
  if (!target.deviceId || !target.bundleId || observed.bundleId !== target.bundleId) throw new Error('缺少明确设备或应用');
  guard();
  const fresh = await deps.read(target.bundleId, target.deviceId);
  guard();
  if (fresh.bundleId !== target.bundleId || fresh.revision !== observed.revision
    || !same(generations(fresh), generations(observed)) || !same(fresh.settings, observed.settings))
    throw new Error('配置或运行进程已变化，请重新读取后操作');
  const settings = planBoardCapture(fresh, target.board, enabled, pause, target.deviceId);
  guard();
  const reply = await deps.write(target.bundleId, target.deviceId, fresh.revision, settings, generations(fresh));
  guard();
  checkSnapshot(reply, target.board);
  if (reply.bundleId !== target.bundleId || !same(generations(reply), generations(fresh)) || !same(reply.settings, settings))
    throw new Error('保存回执与本次目标不一致；结果未确认，请重新读取，不要直接重发');
  const savedPause: PausedBoard | undefined = enabled ? undefined : {
    deviceId: target.deviceId, bundleId: target.bundleId, board: target.board, revision: reply.revision, processGenerations: generations(reply), settings: copySettings(reply.settings),
    catalogue: canonical(reply.catalogue), parents: Object.fromEntries(BOARD_GROUPS[target.board].map(id => [id, fresh.settings.capture.groups[id].enabled])),
  };
  return { snapshot: reply, pause: savedPause };
}
