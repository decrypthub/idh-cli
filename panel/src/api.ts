import { initialDeviceId } from './appRuntime.ts';
// IDH 面板 API 客户端。直连 idh-cli 面板服务器（同源），服务器转发到当前选中设备的 idhjd。
// 数据模型是 iOS 原生语义：事件 category 为 0-8 数字、kind 为 crypto/network/observation，
// 加密事件携带 keyHex/ivHex/inputHex/outputHex 真实字节（agent 截断到 64/32/256/256 字节）。

// ---- 类型：IDH 原生事件模型 ----
export interface DhEvent {
  seq: number; appSeq?: number; sourceSeq?: number; agentSeq?: number;
  timeMs: number; category: number; kind: string;
  algorithm?: string; operation?: string; detail?: string; preview?: string;
  publicKeyInfo?: string;
  inLen?: number; outLen?: number; keyLen?: number; ivLen?: number;
  keyHex?: string; ivHex?: string; inputHex?: string; outputHex?: string;
  phase?: string; update?: boolean;
  callId?: string; parentCallId?: string; asyncTaskId?: string;
}
// category: 0 摘要 1 HMAC 2 对称 3 非对称 4 文件 5 系统 6 网络 7 Keychain 8 其他
export const CAT = { digest: 0, hmac: 1, sym: 2, asym: 3, file: 4, system: 5, net: 6, keychain: 7, other: 8 } as const;
export const CRYPTO_CATS = '0,1,2,3,8';
export const SYSTEM_CATS = '4,5';

export interface EventsReply {
  ok?: boolean; events?: DhEvent[];
  hasMore?: number | boolean; hasOlder?: number | boolean;
  latestSeq?: number; oldestSeq?: number; next?: number;
  summary?: { lastSeq?: number; count?: number; updatedAtMs?: number; bundleId?: string; byCategory?: number[] };
  error?: string;
}

export interface DhDevice {
  id: string; address: string; kind: string; transport?: string | null;
  online: boolean | null; selected: boolean;
  connectionName?: string; displayName?: string; identitySource?: string; identityHint?: string; preferenceKey?: string;
}
/** 重连结果：内核侧重新解析并探活后的结论。 */
export interface DeviceReconnect {
  id?: string; online?: boolean; movedFrom?: string | null; error?: string | null;
}
export interface DevicesReply {
  devices?: DhDevice[]; usb?: string[]; selected?: string;
  reconnect?: DeviceReconnect; error?: string;
}

export interface DhApp {
  bundleId: string; name?: string; execName?: string;
  kind?: string; running?: boolean; historyOnly?: boolean;
}
/** /api/apps 的 recorded[]：idhjd 侧已记录过事件的 App 清单（服务端只返回 total>0 的，
 *  并按 updated_ms DESC 排序），含当前是否有活进程。 */
export interface DhRecordedApp {
  bundleId: string;
  /** idhjd 用 int 装箱（@(live != nil) → numberWithInt），JSON 化成 1/0；
   *  apps[] 的 running 是 BOOL 装箱，JSON 化成 true/false。两种都要认。 */
  running?: boolean | number;
  // 以下字段对应真实 payload，前端目前只消费 bundleId/running。
  pid?: number; count?: number; lastSeq?: number; updatedAtMs?: number;
  byCategory?: number[]; processGeneration?: string; httpPort?: number;
}
export interface AppsReply {
  ok?: boolean; scope?: string[]; apps?: DhApp[]; recorded?: DhRecordedApp[]; error?: string;
}
/** running 归一：recorded[] 里是 1/0，apps[] 里是 true/false。 */
export const isRunning = (v: unknown): boolean => v === true || v === 1 || v === 'true' || v === '1';

export interface FsEntry { name: string; type: string; size?: number; mtime?: number }
export interface FsListReply { path?: string; parent?: string | null; entries?: FsEntry[]; limited?: boolean; error?: string }
// idhjd 的预览只回一种形态：format=text 是文本，format=hex 是已经排好版的 hexdump。
export interface FsPreviewReply {
  ok?: boolean; path?: string; text?: string; format?: 'text' | 'hex';
  size?: number; truncated?: boolean; error?: string;
}

export interface DumpStatus {
  state?: string; stage?: string; progress?: number; mode?: string;
  binReady?: boolean; ipaReady?: boolean; binName?: string; ipaName?: string; error?: string;
}

// ---- 耗时统计（保留 ADH 工艺）----
export interface PerfSample { last: number; total: number; peak: number; n: number }
const perf = new Map<string, PerfSample>();
export function perfStats() { return perf; }
export function perfMs(label: string) { return perf.get(label)?.last ?? 0; }
export function perfReport() {
  return [...perf.entries()]
    .sort((a, b) => b[1].total - a[1].total)
    .map(([k, s]) => `${k}  last=${Math.round(s.last)}ms avg=${Math.round(s.total / s.n)}ms peak=${Math.round(s.peak)}ms n=${s.n}`);
}
if (typeof window !== 'undefined') (window as unknown as { perfReport: typeof perfReport }).perfReport = perfReport;
function notePerf(label: string, ms: number) {
  const s = perf.get(label) ?? { last: 0, total: 0, peak: 0, n: 0 };
  s.last = ms; s.total += ms; s.peak = Math.max(s.peak, ms); s.n++;
  perf.set(label, s);
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public payload: unknown) { super(message); }
}
export class ConnectionRenameUnconfirmedError extends Error {
  constructor() { super('connection_rename_unconfirmed'); }
}
/** Same value rules as the CLI's connection_label, before an ambiguous transport failure. */
export function normalizedConnectionName(value: string): string {
  if (typeof value !== 'string' || Array.from(value.trim()).length > 64 || /\p{C}/u.test(value))
    throw new ApiError('invalid_connection_label', 400, { error: 'invalid_connection_label' });
  return value.trim();
}

// Each window owns its target. A different window may change the server's default selection.
let deviceContext = initialDeviceId(
  typeof document === 'undefined' ? '' : (document.querySelector<HTMLMetaElement>('meta[name="idh-device-endpoint"]')?.content ?? ''),
  typeof location === 'undefined' ? '' : location.hash,
);
export const getDeviceContext = () => deviceContext;
export function setDeviceContext(id: string) { deviceContext = id; }
/** Bind browser-native image/download requests as well as fetch requests. */
export function deviceUrl(path: string, id = deviceContext): string {
  if (!id) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${new URLSearchParams({ __idhDevice: id })}`;
}

export async function api<T = unknown>(path: string, init?: RequestInit, timeoutMs = 8000, deviceId = deviceContext, validateResponse?: (response: Response) => void): Promise<T> {
  const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
  const t0 = performance.now();
  const controller = new AbortController(), external = init?.signal;
  const onAbort = () => controller.abort(external?.reason);
  if (external?.aborted) onAbort(); else external?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException('request_timeout', 'TimeoutError')), timeoutMs);
  try {
    const headers = new Headers(init?.headers);
    if (deviceId && path.split('?')[0] !== '/api/devices') headers.set('X-IDH-Device', deviceId);
    const res = await fetch(path, { ...init, headers, signal: controller.signal, cache: 'no-store' });
    const ms = performance.now() - t0;
    notePerf(label, ms);
    if (!res.ok) {
      // 服务端的 {"error": "..."} 比 "400 Bad Request" 有用得多：设备增删的失败原因要靠它
      let detail = '';
      let payload: unknown;
      try {
        const body = (await res.json()) as { error?: unknown };
        payload = body;
        if (body && typeof body.error === 'string') detail = body.error;
      } catch { /* 错误体不一定是 JSON */ }
      throw new ApiError(detail || `${res.status} ${res.statusText}`, res.status, payload);
    }
    validateResponse?.(res);
    return (await res.json()) as T;
  } catch (e) {
    notePerf(label, performance.now() - t0);
    throw e;
  } finally {
    clearTimeout(timer); external?.removeEventListener('abort', onAbort);
  }
}
const post = <T = unknown>(path: string, body: unknown, timeoutMs?: number, deviceId?: string) =>
  api<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, timeoutMs, deviceId);
// Mutations share the CLI registry lock, then return a probed device list (up to 8 workers)
// and USB enumeration. Keep the existing 30s budget; abort is not proof of no write.
const DEVICE_TIMEOUT_MS = 30000;
const postDevice = <T = unknown>(body: unknown) => post<T>('/api/devices', body, DEVICE_TIMEOUT_MS);

// ---- 设备 ----
// 列表同理要放宽：服务端对每台设备做 health + /api/stats 两次探测（各 3s），设备多时
// 默认 8s 会偶发超时，导致「删掉的设备还在列表里」这种看起来像缓存的假象。
export const getDevices = () => api<DevicesReply>('/api/devices', undefined, DEVICE_TIMEOUT_MS);
export const selectDevice = (id: string) => postDevice<DevicesReply>({ action: 'select', id });
export const addDevice = (address: string) => postDevice<DevicesReply>({ action: 'add', address });
export const addUsbDevice = (udid: string) => postDevice<DevicesReply>({ action: 'add', usb: udid });
export const removeDevice = (id: string) => postDevice<DevicesReply>({ action: 'remove', id });
export const renameDevice = (id: string, name: string) => {
  normalizedConnectionName(name);
  return postDevice<DevicesReply>({ action: 'rename', id, name });
};
export const reconnectDevice = (id: string) => postDevice<DevicesReply>({ action: 'reconnect', id });

// ---- 应用与注入范围（作用于当前选中设备）----
export const getApps = () => api<AppsReply>('/api/apps');
export interface ScopeReply { ok?: boolean; scope?: string[]; error?: string }
export const getScope = (deviceId?: string) => api<ScopeReply>('/api/injection-scope', undefined, undefined, deviceId);
export const getAgentHealth = (deviceId?: string, signal?: AbortSignal) => api<{ ok?: boolean; service?: string; apps?: Array<{ bundleId: string; pid?: number; processGeneration?: string }> }>('/health', signal ? { signal } : undefined, undefined, deviceId);
export const scopeAdd = (bundle: string, deviceId?: string) => post<ScopeReply>('/api/injection-scope', { add: [bundle], remove: [] }, undefined, deviceId);
export const scopeRemove = (bundle: string, deviceId?: string) => post<ScopeReply>('/api/injection-scope', { add: [], remove: [bundle] }, undefined, deviceId);
export interface AppControlReply { ok?: boolean; stopped?: boolean; relaunched?: boolean; error?: string }
export const relaunchApp = (bundle: string, deviceId?: string, processGenerations?: string[]) =>
  post<AppControlReply>('/api/apps/relaunch', { bundleId: bundle, ...(processGenerations ? { processGenerations } : {}) }, undefined, deviceId);
export const stopApp = (bundle: string, deviceId: string, processGenerations: string[]) =>
  post<AppControlReply>('/api/apps/stop', { bundleId: bundle, processGenerations }, undefined, deviceId);
export const clearAppEvents = (bundle: string) => post<{ ok?: boolean; error?: string }>('/api/apps/clear', { bundleId: bundle });

export interface CapturePolicy { groups: Record<string, { enabled: boolean; leaves: Record<string, boolean> }> }
export interface AppSettings {
  schemaVersion: 2;
  capture: CapturePolicy;
  noise: Record<'crypto' | 'sys', { enabled: boolean; patterns: string[] }>;
  spoof: { jb: { on: boolean; paths: string[]; schemes: string[]; images: string[] }; anti_debug: { on: boolean };
    device: { on: boolean; hw_machine: string; hw_model: string; os_version: string; device_name: string; idfv: string; idfa: string } };
  logging: { maxEntries: number; maxFileBytes: number };
}
export interface CaptureLeaf { id: string; title: string; methods: string[] }
export interface CaptureGroup extends CaptureLeaf { leaves: CaptureLeaf[]; dependencies?: string[]; bindingEvidence?: string }
export interface AppSettingsProcess {
  pid: number; processGeneration: string; agentBuild: string; applied: boolean;
  settings: AppSettings | null; appliedRevision: string; bindings: Record<string, boolean>;
}
export interface AppSettingsSnapshot {
  ok: boolean; bundleId: string; revision: string; settings: AppSettings;
  status: 'offline' | 'pending' | 'applied'; processGenerations: string[];
  processes: AppSettingsProcess[]; catalogue: CaptureGroup[]; maxDocumentBytes: number; error?: string;
}
const appSettingsPath = (bundle: string) => `/api/apps/${encodeURIComponent(bundle)}/settings`;
export const getAppSettings = (bundle: string, deviceId: string, signal?: AbortSignal) =>
  api<AppSettingsSnapshot>(`${appSettingsPath(bundle)}?${new URLSearchParams({ deviceId })}`, { signal }, undefined, deviceId);
export const saveAppSettings = (bundle: string, deviceId: string, revision: string, settings: AppSettings, processGenerations: string[]) =>
  post<AppSettingsSnapshot>(appSettingsPath(bundle), { deviceId, revision, settings, processGenerations }, undefined, deviceId);
export type DeviceProfile = Pick<AppSettings['spoof']['device'], 'hw_machine' | 'hw_model' | 'os_version' | 'device_name' | 'idfv' | 'idfa'>;
export const generateDeviceProfile = (deviceId: string) => api<{ok: boolean; label: string; profile: DeviceProfile}>('/api/device-profile', {}, undefined, deviceId);
export const appIconUrl = (bundle: string) => deviceUrl(`/api/apps/${encodeURIComponent(bundle)}/icon`);

// ---- 事件 ----
export interface EventsQuery {
  categories?: string;   // 逗号分隔数字，如 '0,1,2,3'
  limit?: number;
  after?: number;        // 增量：取 seq > after
  before?: number;       // 分页：取 seq < before（向过去翻页）
}
export function getEvents(bundle: string, q: EventsQuery = {}, deviceId?: string, signal?: AbortSignal) {
  const p = new URLSearchParams();
  if (q.categories) p.set('categories', q.categories);
  // idhjd 单页硬上限 200，超限直接 4xx/502；更大的分页靠 before 游标
  if (q.limit != null) p.set('limit', String(Math.min(q.limit, 200)));
  if (q.after != null) p.set('after', String(q.after));
  if (q.before != null) p.set('before', String(q.before));
  return api<EventsReply>(`/api/apps/${encodeURIComponent(bundle)}/events?${p.toString()}`, signal ? { signal } : undefined, undefined, deviceId);
}

// ---- 进程工具（经 idhjd 代理到进程内 agent）----
const tools = (bundle: string, path: string) => `/api/apps/${encodeURIComponent(bundle)}/tools/${path}`;
export interface FsRequestOptions { signal?: AbortSignal; processGeneration?: string; processPid?: number }
function fileDevice(deviceId: string) {
  if (typeof deviceId !== 'string' || !deviceId) throw Error('文件来源设备尚未确认。');
  return deviceId;
}
function filePath(bundle: string, path: string, resource: string, options: FsRequestOptions = {}) {
  let query = `path=${encodeURIComponent(path)}`;
  if (options.processGeneration != null) {
    if (!options.processGeneration) throw Error('文件来源进程尚未确认。');
    query += `&processGeneration=${encodeURIComponent(options.processGeneration)}`;
  }
  return `${tools(bundle, resource)}?${query}`;
}
function fileRequest<T>(bundle: string, path: string, resource: string, deviceId: string, options: FsRequestOptions = {}) {
  return api<T>(filePath(bundle, path, resource, options), options.signal ? { signal: options.signal } : undefined, undefined, fileDevice(deviceId), response => {
    const pid = response.headers.get('X-IDH-Process-Pid');
    if (options.processGeneration != null && (response.headers.get('X-IDH-Process-Generation') !== options.processGeneration
      || !pid || !/^[1-9]\d*$/.test(pid) || !Number.isSafeInteger(Number(pid))
      || (options.processPid != null && pid !== String(options.processPid))))
      throw Error('文件响应进程身份已变化，请重新读取目录。');
  });
}
export const fsList = (bundle: string, path: string, deviceId: string, options?: FsRequestOptions) =>
  fileRequest<FsListReply>(bundle, path, 'files', deviceId, options);
export const fsPreview = (bundle: string, path: string, deviceId: string, options?: FsRequestOptions) =>
  fileRequest<FsPreviewReply>(bundle, path, 'files/preview', deviceId, options);
export const fsDownloadUrl = (bundle: string, path: string, deviceId: string, options?: FsRequestOptions) =>
  deviceUrl(filePath(bundle, path, 'files/download', options), fileDevice(deviceId));

export interface SymbolsImage { idx: number; main?: boolean; name: string; imports: number }
export interface SymbolsReply { idx: number; name: string; main?: boolean; total: number; shown: number; symbols: string[]; error?: string }
export interface DumpImage { name?: string; kind?: string; size?: number; cryptid?: number; encrypted?: boolean }
export const getImages = (bundle: string, deviceId?: string, signal?: AbortSignal) =>
  api<{ images?: SymbolsImage[]; error?: string }>(tools(bundle, 'symbols/images'), signal ? { signal } : undefined, undefined, deviceId);
export const searchSymbols = (bundle: string, q: string, image: number, deviceId?: string, signal?: AbortSignal) => {
  if (!Number.isSafeInteger(image) || image < 0) throw Error('请选择有效的进程模块');
  const p = new URLSearchParams({ q, img: String(image), limit: '500' });
  return api<SymbolsReply>(`${tools(bundle, 'symbols')}?${p.toString()}`, signal ? { signal } : undefined, undefined, deviceId);
};

/** Dump artifacts belong to one observed process, never the mutable window default. */
export interface DumpTarget { deviceId: string; processGeneration: string; pid: number }
export class ProcessToolSourceError extends Error {}
function dumpToolPath(bundle: string, path: string, target: DumpTarget, query: Record<string, string> = {}) {
  if (!bundle || !target || !target.deviceId || !target.processGeneration || !Number.isSafeInteger(target.pid) || target.pid <= 0)
    throw new ProcessToolSourceError('Dump 进程身份尚未确认，请刷新。');
  return `${tools(bundle, path)}?${new URLSearchParams({ ...query, processGeneration: target.processGeneration })}`;
}
function dumpRequest<T>(bundle: string, path: string, target: DumpTarget, signal?: AbortSignal, mode?: 'bin' | 'ipa') {
  const url = dumpToolPath(bundle, path, target, mode ? { mode } : {});
  return api<T>(url, { signal, ...(mode ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' } : {}) }, undefined, target.deviceId, response => {
    if (response.headers.get('X-IDH-Process-Generation') !== target.processGeneration
      || response.headers.get('X-IDH-Process-Pid') !== String(target.pid))
      throw new ProcessToolSourceError('Dump 响应的进程身份已变化，请刷新后重试。');
  });
}
export const getDumpStatus = (bundle: string, target: DumpTarget, signal?: AbortSignal) =>
  dumpRequest<DumpStatus>(bundle, 'dump/status', target, signal);
export const getDumpImages = (bundle: string, target: DumpTarget, signal?: AbortSignal) =>
  dumpRequest<{ images?: DumpImage[]; total?: number; encryptedCount?: number; error?: string }>(bundle, 'dump/images', target, signal);
export const startDump = (bundle: string, mode: 'bin' | 'ipa', target: DumpTarget, signal?: AbortSignal) =>
  dumpRequest<{ started?: boolean; error?: string }>(bundle, 'dump', target, signal, mode);
export const dumpDownloadUrl = (bundle: string, kind: 'bin' | 'ipa', target: DumpTarget) =>
  deviceUrl(dumpToolPath(bundle, 'dump/download', target, { kind }), target.deviceId);
export const dumpImageUrl = (bundle: string, name: string, target: DumpTarget) =>
  deviceUrl(dumpToolPath(bundle, 'dump/image', target, { name }), target.deviceId);

export interface ArtifactSource extends DumpTarget { ownershipKey: string; bundleId: string }
export interface LedgerArtifact {
  taskId: null; taskCorrelation: 'not-provided-by-device';
  id: string; kind: 'bin' | 'ipa' | 'image'; filename: string; sha256: string; bytes: number;
  contentType: string; cacheAvailable: boolean; cacheAvailability: string; cacheState: string;
  downloadedAt: number; source: ArtifactSource;
}
export interface LedgerTask {
  id: string; mode: 'bin' | 'ipa' | 'image'; state: 'idle' | 'running' | 'done' | 'failed' | 'unconfirmed';
  source: ArtifactSource; evidence: string; deviceAccepted: boolean; ready: Record<string, string>;
  createdAt: number; observedAt: number; stage?: string; progress?: number; error?: string;
  lastConfirmedState?: string; artifacts: LedgerArtifact[];
}
export interface ArtifactHistory {
  ok: true; origin: 'pc-observed-receipts'; phoneStateAuthoritative: false;
  tasks: LedgerTask[]; artifacts: LedgerArtifact[];
  warning: string; indexPath: string; cachePath: string;
  budget: { maxTasks: number; maxArtifacts: number; maxIndexBytes: number; maxCacheBytes: number; maxArtifactBytes: number };
}
function artifactPath(bundle: string, id?: string) {
  if (!bundle || (id != null && !/^[0-9a-f]{32}$/.test(id))) throw Error('无效的产物标识');
  return `/api/apps/${encodeURIComponent(bundle)}/artifacts${id ? `/${id}/download` : ''}`;
}
export const getArtifactHistory = (bundle: string, deviceId: string, signal?: AbortSignal) =>
  api<ArtifactHistory>(artifactPath(bundle), { signal }, undefined, deviceId);
export async function getCachedArtifact(bundle: string, deviceId: string, artifact: LedgerArtifact, signal?: AbortSignal): Promise<Blob> {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException('cache_download_timeout', 'TimeoutError')), 30000);
  try {
    const response = await fetch(artifactPath(bundle, artifact.id), {
      headers: { 'X-IDH-Device': deviceId, Accept: 'application/octet-stream' }, signal: controller.signal, cache: 'no-store',
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null) as { error?: string } | null;
      throw new ApiError(payload?.error || `下载失败 ${response.status}`, response.status, payload);
    }
    if (response.headers.get('X-IDH-Artifact-Source') !== 'pc-verified-cache'
      || response.headers.get('X-IDH-Artifact-Sha256') !== artifact.sha256)
      throw Error('本机副本校验回执不匹配，已阻止下载。');
    const blob = await response.blob();
    if (blob.size !== artifact.bytes) throw Error('本机副本字节数不匹配，已阻止下载。');
    return blob;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}

export interface WebKitProbeConfig { enabled: boolean; redact: boolean; allow: string[]; deny: string[] }
export interface WebKitProbeReply { ok: boolean; source: {pid: number; processGeneration: string}; data: WebKitProbeConfig & {taskScope: 'process'; persisted: false; note: string} }
export const getWebKitProbe = (bundle: string,device: string) => api<WebKitProbeReply>(`/api/apps/${encodeURIComponent(bundle)}/advanced/webkit-probe`,{},undefined,device);
export const setWebKitProbe = (bundle: string,device: string,generation: string,config: WebKitProbeConfig) => post<WebKitProbeReply>(`/api/apps/${encodeURIComponent(bundle)}/advanced/webkit-probe`,{deviceId:device,processGeneration:generation,...config},undefined,device);
