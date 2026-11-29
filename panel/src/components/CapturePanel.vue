<script setup lang="ts">
import { NPopover } from 'naive-ui';
import {isCryptoEvent} from '../eventSemantics';
import { CRYPTO_CATS } from '../api';
import { computed, reactive, ref, shallowRef, watch, onMounted, onUnmounted, onActivated, onDeactivated, nextTick } from 'vue';
import { store, belongsToApp, capRemoveWhere, capDisplayCap, DISPLAY_CAPS, panelDisplay, savePanelDisplay, hiddenHooks, setHidden, toast } from '../store';
import { getEvents, getAgentHealth, type DhEvent } from '../api';
import { catClass, cryptoView, capturePreviewPlaceholder, nativeEventTitle, systemRow, rowLens, fmtTime, CATLABEL, type CatKey } from '../capview';
import { SearchOutline, FilterOutline, ArrowDownOutline } from '@vicons/ionicons5';
import CapDetail from './CapDetail.vue';
import WebKitProbePanel from './WebKitProbePanel.vue';
const probeOpen=ref(false),probeVisited=ref(false);
import { isToolRelatedProbe } from '../toolProbes';
import { registerCaptureCount, captureCountTitle } from '../captureCounts';
const toolProbesExpanded=ref(false);
const toolProbeCount=computed(()=>rows.value.filter(isToolRelatedProbe).length);
const displayRows=computed(()=>toolProbesExpanded.value ? rows.value : rows.value.filter(c=>!isToolRelatedProbe(c)));
const historyOnly=computed(()=>store.apps.some(a=>a.bundleId===store.chosenPkg&&a.historyOnly));
watch(()=>[store.selectedDeviceKey,store.chosenPkg],()=>{toolProbesExpanded.value=false;});
import { mergeTimeline, TIMELINE_BUDGET } from '../captureTimeline';
import { captureSource, freezeRecords, oldestSequence } from '../captureSnapshot';
import { rememberReadingPosition, restoredReadingTop, type ReadingPosition } from '../readingPosition';
import { NETWORK_PROTOCOLS, networkFacts, eventMatcher, eventFilterError, type EventFilterSnapshot } from '../eventQuery';
import { readSharedArchive } from '../sharedArchive';
import { ARCHIVE_BUDGET, copyExportRecords, exportEnvelope, exportFilename,
  type ExportScope, type ExportSource, type ExportSelection, type ArchiveCoverage } from '../eventExport';

const props = defineProps<{ kind: 'crypto' | 'system' | 'net' | 'keychain' }>();

const filter = reactive({
  q: '', min: null as number | null, max: null as number | null,
  cat: -2, paused: false, kind: 'all', protocol: '', operation: '', peer: '',
});
const advOpen = ref(false), moreOpen = ref(false), followLatest = ref(true);
const searchInput = ref<{ focus: () => void } | null>(null);
const modalOpen = computed(() => store.settingsOpen || store.appDialogOpen || store.appControlOpen || store.helpOpen || (store as typeof store & {deviceDialogOpen?: boolean}).deviceDialogOpen);
const sel = ref<number | null>(null);
const selDetail = ref<DhEvent | null>(null);
const scrollTop = ref(0);
const listElement = ref<HTMLElement | null>(null), detailElement = ref<HTMLElement | null>(null);
const readingPosition = shallowRef<ReadingPosition | null>(null);
const detailScrollTop = ref(0);
let boardActive = true, restoreRequest = 0;
const newCount = ref(0);
let lastObservedSeq = 0;
const frozenSource = ref<DhEvent[] | null>(null);
const clearedSeqs = ref(new Set<number>());

// ---- 分页与时间窗口状态 ----
const cursorStack = ref<Array<number | null>>([]);
const currentBeforeSeq = ref<number | null>(null);
const pagedItems = ref<DhEvent[] | null>(null);
const retainedItems = shallowRef<DhEvent[]>([]), timelineWarning = ref('');
let blockedStoreSource: DhEvent[] | null = null;
let historyGenerationKey: string | null = null;
function generationKey(health: { apps?: Array<{ bundleId: string; pid?: number; processGeneration?: string }> }, pkg: string) {
  if (!Array.isArray(health.apps)) throw Error('未取得进程代集合，历史读取未确认');
  const values = health.apps.filter(app => app.bundleId === pkg).map(app => {
    if (typeof app.pid !== 'number' || !Number.isSafeInteger(app.pid) || app.pid <= 0 || typeof app.processGeneration !== 'string' || !app.processGeneration) throw Error('进程来源不完整，历史读取未确认');
    return `${app.pid}:${app.processGeneration}`;
  });
  return values.sort().join('|');
}
function invalidateGeneration(key: string) {
  historyGenerationKey = key; retainedItems.value = []; pagedItems.value = null; followLatest.value = false;
  frozenSource.value = filter.paused ? [] : null; blockedStoreSource = store.capItems;
  cursorStack.value = []; currentBeforeSeq.value = null; resetDetailAndReading();
}
const pagedHasMore = ref(false);
const pageLoading = ref(false);
const pageError = ref('');
let contextEpoch = 0, pageRequest = 0;
let pageController: AbortController | null = null;
const selectedDevice = computed(() => store.devices.find(d => d.key === store.selectedDeviceKey));
const exportOpen = ref(false), exportBusy = ref(false), exportError = ref('');
const exportScope = ref<ExportScope>('archive-matches');
const exportProgress = ref('');
const exportMaxHeight = ref('65dvh');
let exportRequest = 0, exportController: AbortController | null = null;
interface ExportIntent {
  epoch: number; source: ExportSource; selection: ExportSelection; filters: EventFilterSnapshot;
  page: DhEvent[]; loaded: DhEvent[]; categories: string;
}
const exportIntent = shallowRef<ExportIntent | null>(null);

// 时间范围：毫秒时间戳，n-date-picker 直接绑定。服务端不支持时间窗查询，按客户端过滤已加载记录。
const fromMs = ref<number | null>(null);
const toMs = ref<number | null>(null);
const fromTs = computed(() => fromMs.value);
const toTs = computed(() => toMs.value);
const hasTimeRange = computed(() => fromTs.value !== null || toTs.value !== null);
const isHistoricalMode = computed(() => pagedItems.value !== null);

const CAT_BY_SEL: Record<number, CatKey> = { 0: 'digest', 1: 'hmac', 2: 'sym', 3: 'asym' };
const SYS_KINDS: Array<[string, string]> = [['all', '全部活动'], ['system', '系统调用'], ['file', '文件读写']];
const LIST_ID: Record<string, string> = { crypto: 'cc-list', system: 'sy-list', net: 'nt-list', keychain: 'kc-list' };
const HEAD_LABELS: Record<string, [string, string, string]> = {
  crypto: ['算法', '输入预览', '输入 → 输出'],
  system: ['函数', '输入对象', '操作'],
  net: ['入口', '内容预览 / 对端', '操作'],
  keychain: ['操作', '内容预览', '状态'],
};

function matchesPanel(c: DhEvent): boolean {
  if (props.kind === 'crypto') {
    if (!isCryptoEvent(c)) return false;
  } else if (props.kind === 'system') {
    if (c.category !== 4 && c.category !== 5) return false;
    if (filter.kind !== 'all') return c.category === (filter.kind === 'file' ? 4 : 5);
  } else if (props.kind === 'net') {
    if (c.category !== 6) return false;
  } else if (props.kind === 'keychain') {
    if (c.category !== 7) return false;
  }
  return true;
}

function serverCategories(): string {
  if (props.kind === 'crypto') return CRYPTO_CATS;
  if (props.kind === 'system') return filter.kind === 'all' ? '4,5' : filter.kind === 'file' ? '4' : '5';
  if (props.kind === 'net') return '6';
  return '7';
}

function filterSnapshot(): EventFilterSnapshot {
  return { board: props.kind, q: filter.q, min: filter.min, max: filter.max, category: filter.cat,
    systemKind: filter.kind, fromMs: fromTs.value, toMs: toTs.value, protocol: filter.protocol,
    operation: filter.operation, peer: filter.peer, hiddenKeys: [...hiddenHooks], clearedSeqs: [...clearedSeqs.value] };
}
function recordSearchText(c: DhEvent): string {
  const v = isCryptoEvent(c) ? cryptoView(c) : null;
  return [c.algorithm, c.operation, c.detail, c.preview, v?.preview, v?.title, v?.direction].filter(Boolean).join(' ');
}
const filterError = computed(() => eventFilterError(filterSnapshot()));
function applyClientFilter(source: DhEvent[], includeHidden = true): DhEvent[] {
  return source.filter(c => belongsToApp(c)).filter(eventMatcher(filterSnapshot(), includeHidden, recordSearchText));
}

// 本板块归属当前应用的记录（过滤前）
const scoped = computed(() => store.capItems.filter(c => matchesPanel(c)));

const rawSource = computed(() => captureSource(retainedItems.value, frozenSource.value, pagedItems.value));
function retainRecords(incoming: DhEvent[]) {
  try {
    const merged = mergeTimeline(retainedItems.value, incoming.filter(matchesPanel));
    retainedItems.value = merged;
    if (pagedItems.value !== null && !filter.paused) pagedItems.value = merged;
    timelineWarning.value = '';
    return true;
  } catch (error) { timelineWarning.value = (error as Error).message; return false; }
}
watch(() => store.capItems, source => {
  if (source === blockedStoreSource) return;
  blockedStoreSource = null;
  const preserve = !followLatest.value || sel.value !== null;
  if (preserve) captureReadingPosition();
  if (retainRecords(source) && preserve) void restoreReadingPosition();
}, { immediate: true, deep: true, flush: 'pre' });
const visible = computed(() => applyClientFilter(rawSource.value));
const hiddenMatching = computed(() => applyClientFilter(rawSource.value, false).length - visible.value.length);

function cancelPage() {
  pageRequest++; pageController?.abort(); pageController = null; pageLoading.value = false;
}
async function loadServerPage(beforeSeq: number | null): Promise<boolean> {
  if (!store.chosenPkg || pageLoading.value) return false;
  if (beforeSeq !== null) followLatest.value = false;
  const pkg = store.chosenPkg, device = store.selectedDeviceKey, epoch = contextEpoch;
  const categories = serverCategories(), limit = capDisplayCap.value;
  pageController?.abort(); const controller = new AbortController(); pageController = controller;
  const request = ++pageRequest;
  const current = () => epoch === contextEpoch && request === pageRequest && !controller.signal.aborted;
  pageLoading.value = true; pageError.value = '';
  try {
    const beforeGeneration = generationKey(await getAgentHealth(device, controller.signal), pkg) || historyGenerationKey || '';
    if (!current()) return false;
    if (historyGenerationKey && beforeGeneration && historyGenerationKey !== beforeGeneration) { invalidateGeneration(beforeGeneration); throw Error('进程代已变化，旧时间线已隔离；请跳到最新后重读历史'); }
    historyGenerationKey = beforeGeneration;
    const items: DhEvent[] = [], seen = new Set<number>();
    let cursor = beforeSeq ?? undefined, older = false;
    // idhjd's physical page is <=200. Fulfil the selected display size with bounded cursor reads.
    const started = Date.now();
    for (let n = 0; n < Math.min(16, TIMELINE_BUDGET.maxPages) && items.length < limit; n++) {
      if (Date.now() - started > TIMELINE_BUDGET.maxMs) throw Error('历史读取超时预算，已加载记录保持不变');
      const wanted = Math.min(200, limit - items.length);
      const r = await getEvents(pkg, { categories, before: cursor, limit: wanted }, device, controller.signal);
      if (!current()) return false;
      if (r.ok === false || r.error || !Array.isArray(r.events)) throw Error(r.error || '无效分页记录');
      if (![0, 1, false, true].includes(r.hasOlder!)) throw Error('设备未提供有效分页边界');
      const page = r.events;
      if (page.length > wanted || page.some(c => !Number.isSafeInteger(c.seq) || c.seq <= 0 ||
        (cursor !== undefined && c.seq >= cursor) || seen.has(c.seq))) throw Error('分页序号重复或未前移');
      for (const c of page) { if (seen.has(c.seq)) throw Error('分页序号重复'); seen.add(c.seq); items.push(c); }
      older = !!r.hasOlder;
      if (!older) break;
      if (!page.length) throw Error('空页无法继续翻查');
      cursor = Math.min(...page.map(c => c.seq));
    }
    if (older && items.length < limit) throw Error('分页读取达到请求预算，请减小每页条数');
    if (!current()) return false;
    const afterGeneration = generationKey(await getAgentHealth(device, controller.signal), pkg) || beforeGeneration;
    if (!current()) return false;
    if (afterGeneration !== beforeGeneration) { invalidateGeneration(afterGeneration); throw Error('读取期间进程代变化，旧回复未加入时间线；请跳到最新后重试'); }
    const retained = mergeTimeline(retainedItems.value, items);
    const displayed = filter.paused ? mergeTimeline(rawSource.value, items) : retained;
    captureReadingPosition();
    // A prepend must preserve the old top row, even when the reader touched the top edge.
    if (readingPosition.value) readingPosition.value = { ...readingPosition.value, atTop: false };
    retainedItems.value = retained; pagedItems.value = displayed;
    pagedHasMore.value = older; currentBeforeSeq.value = beforeSeq; timelineWarning.value = '';
    await restoreReadingPosition();
    return true;
  } catch (error) {
    if (current()) { pageError.value = error instanceof Error ? error.message : '读取分页记录失败'; toast(pageError.value); }
    return false;
  } finally {
    if (request === pageRequest && epoch === contextEpoch) { pageLoading.value = false; pageController = null; }
  }
}

const liveOrPagedRows = computed(() => visible.value);
const rows = liveOrPagedRows;
watch(() => filter.paused, p => {
  frozenSource.value = p ? freezeRecords(rawSource.value) : null;
  if (!p) { retainRecords(store.capItems); if (pagedItems.value !== null) pagedItems.value = retainedItems.value; }
  lastObservedSeq = scoped.value.at(-1)?.seq ?? 0;
  if (!p) newCount.value = 0;
});

const pageNumber = computed(() => cursorStack.value.length + 1);
const pagePosition = computed(() => {
  // Range belongs to the loaded/frozen window, never the independently moving live store cache.
  const seqs = rawSource.value.filter(row => matchesPanel(row) && belongsToApp(row)).map(row => row.seq);
  return seqs.length ? `#${Math.min(...seqs)}–#${Math.max(...seqs)}` : '';
});
const canPrevPage = computed(() => {
  if (pageLoading.value) return false;
  if (isHistoricalMode.value) return pagedHasMore.value && rawSource.value.length > 0;
  const bucketKey = props.kind === 'crypto' ? 'crypto' : props.kind === 'net' ? 'net' : props.kind === 'keychain' ? 'keychain' : 'system';
  return rawSource.value.length > 0 && (visible.value.length > capDisplayCap.value || store.capHasOlder[bucketKey]);
});
const canNextPage = computed(() => {
  if (pageLoading.value) return false;
  return cursorStack.value.length > 0;
});

async function prevPage() {
  if (!canPrevPage.value) return;
  const oldestShown = oldestSequence(rawSource.value.filter(matchesPanel));
  if (oldestShown == null) return;
  const previous = currentBeforeSeq.value, request = pageRequest + 1;
  if (await loadServerPage(oldestShown) && request === pageRequest) cursorStack.value.push(previous);
}
async function nextPage() {
  if (!canNextPage.value) return;
  const prevCursor = cursorStack.value.at(-1) ?? null;
  if (cursorStack.value.length === 1 && prevCursor === null) {
    cancelPage(); resetDetailAndReading(); cursorStack.value.pop();
    currentBeforeSeq.value = null;
    pagedItems.value = null;
    const el = document.getElementById(LIST_ID[props.kind]);
    el?.scrollTo({ top: 0 });
    return;
  }
  const request = pageRequest + 1;
  if (await loadServerPage(prevCursor) && request === pageRequest) cursorStack.value.pop();
}

function setQuickMinutes(mins: number) {
  fromMs.value = Date.now() - mins * 60_000;
  toMs.value = null;
}
function clearTimeRange() {
  cancelPage(); resetDetailAndReading(); pageError.value = '';
  fromMs.value = null;
  toMs.value = null;
  cursorStack.value = [];
  currentBeforeSeq.value = null;
  pagedItems.value = null;
}

function onPageCapChange(val: number) {
  if (DISPLAY_CAPS.includes(val)) {
    savePanelDisplay({ ...panelDisplay, limit: val });
    if (isHistoricalMode.value) void loadServerPage(currentBeforeSeq.value);
  }
}

// Ascending chronology: follow new records only while the reader stays at the bottom.
watch(() => scoped.value.at(-1)?.seq ?? 0, latest => {
  if (filter.paused || !followLatest.value) {
    if (latest > lastObservedSeq)
      newCount.value += scoped.value.filter(c => c.seq > lastObservedSeq).length;
  } else newCount.value = 0;
  lastObservedSeq = latest;
  if (followLatest.value && !filter.paused && sel.value === null) void nextTick(scrollLatest);
});

const listCount = computed(() => ({ device: store.selectedDeviceKey, app: store.chosenPkg,
  visible: displayRows.value.length, loaded: rawSource.value.filter(c => matchesPanel(c) && belongsToApp(c)).length,
  paused: filter.paused, historical: isHistoricalMode.value, filtered: filterActive.value }));
const unregisterCount = registerCaptureCount(props.kind, () => listCount.value);
onUnmounted(unregisterCount);
const countText = computed(() => `可见 ${displayRows.value.length} 条`);
const countTitle = computed(() => captureCountTitle(listCount.value));

function captureReadingPosition() {
  const el = listElement.value ?? document.getElementById(LIST_ID[props.kind]);
  if (!el || el.isConnected === false || typeof el.getBoundingClientRect !== 'function') return;
  const viewport = el.getBoundingClientRect();
  if (viewport.height <= 0) return; // A cached/phone-detail list may be detached or hidden.
  const rows = Array.from(el.querySelectorAll<HTMLElement>('.row[data-event-seq]')).map(row => {
    const r = row.getBoundingClientRect(); return { seq: Number(row.dataset.eventSeq), top: r.top, bottom: r.bottom };
  });
  readingPosition.value = rememberReadingPosition(el.scrollTop, viewport.top, viewport.bottom, rows);
  scrollTop.value = el.scrollTop;
}
async function restoreReadingPosition() {
  const request = ++restoreRequest, epoch = contextEpoch, anchor = readingPosition.value;
  await nextTick();
  if (!boardActive || request !== restoreRequest || epoch !== contextEpoch) return;
  if (sel.value !== null && detailElement.value) detailElement.value.scrollTop = detailScrollTop.value;
  const el = listElement.value ?? document.getElementById(LIST_ID[props.kind]);
  if (!anchor || !el || el.isConnected === false || typeof el.getBoundingClientRect !== 'function') return;
  const viewport = el.getBoundingClientRect();
  if (viewport.height <= 0) return;
  const row = anchor.seq === null ? null : el.querySelector<HTMLElement>(`.row[data-event-seq="${anchor.seq}"]`);
  const rowRect = row?.getBoundingClientRect();
  el.scrollTop = restoredReadingTop(anchor, el.scrollTop, viewport.top, rowRect?.top, rowRect?.height);
  if (!anchor.atTop && anchor.seq !== null && !row) toast('原阅读记录不在当前列表，可检查筛选、隐藏规则或历史');
  captureReadingPosition();
}
function resetDetailAndReading() {
  restoreRequest++; readingPosition.value = null; scrollTop.value = 0; detailScrollTop.value = 0;
  sel.value = null; selDetail.value = null;
}
function selectRow(c: DhEvent) {
  captureReadingPosition();
  if (sel.value !== c.seq) { detailScrollTop.value = 0; if (detailElement.value) detailElement.value.scrollTop = 0; }
  sel.value = c.seq; selDetail.value = c;
}
async function closeDetail() {
  const selected = sel.value, epoch = contextEpoch, focusRequest = restoreRequest + 1;
  sel.value = null; selDetail.value = null; detailScrollTop.value = 0;
  await restoreReadingPosition();
  if (focusRequest === restoreRequest && epoch === contextEpoch && boardActive && sel.value === null && selected !== null)
    listElement.value?.querySelector<HTMLElement>(`.row[data-event-seq="${selected}"]`)?.focus({ preventScroll: true });
}
function onDetailScroll(e: Event) {
  const el = e.target as HTMLElement;
  if (boardActive && el.isConnected !== false) detailScrollTop.value = el.scrollTop;
}
function onEscape(e: KeyboardEvent) {
  if (moreOpen.value) { e.preventDefault(); moreOpen.value = false; }
  else if (exportOpen.value) { e.preventDefault(); void closeExport(); }
  else if (advOpen.value) { e.preventDefault(); advOpen.value = false; }
  else if (sel.value !== null) { e.preventDefault(); void closeDetail(); }
}
async function openDisplayPreferences() {
  store.settingsSection = 'display';
  store.view = 'settings';
  await nextTick();
  const section = document.getElementById('display-rules');
  section?.scrollIntoView({ block: 'start' });
  section?.focus({ preventScroll: true });
}
function hideLike(key: string) {
  const saved = setHidden(key, false);
  if (!hiddenHooks.has(key)) { toast('请先到设置重新读取显示规则'); return; }
  closeDetail();
  toast(saved ? '已隐藏此类记录，可在显示筛选恢复' : '仅本次隐藏，未能保存到浏览器');
}

function onScroll(e: Event) {
  const el = e.target as HTMLElement;
  if (!boardActive || el.isConnected === false) return;
  scrollTop.value = el.scrollTop; captureReadingPosition();
  const wantsEarlier = el.scrollTop < 72 && canPrevPage.value && !modalOpen.value;
  followLatest.value = !wantsEarlier && !pageLoading.value && el.scrollHeight - el.clientHeight - el.scrollTop <= 48;
  if (followLatest.value) newCount.value = 0;
  if (wantsEarlier && !pageLoading.value) void prevPage();
}
function scrollLatest() {
  if (!boardActive || !followLatest.value || filter.paused || sel.value !== null || typeof document === 'undefined') return;
  const el = listElement.value ?? document.getElementById(LIST_ID[props.kind]);
  if (el) el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
}
function jumpLatest() {
  cancelPage(); resetDetailAndReading(); pageError.value = '';
  filter.paused = false;
  cursorStack.value = [];
  currentBeforeSeq.value = null;
  pagedItems.value = null; retainedItems.value = []; timelineWarning.value = ''; retainRecords(store.capItems);
  scrollTop.value = 0; newCount.value = 0;
  const el = document.getElementById(LIST_ID[props.kind]);
  followLatest.value = true;
  void nextTick(scrollLatest);
}

// ---- 筛选徽标：只算高级筛选项（搜索词在框里可见）----
const advCount = computed(() => {
  let n = 0;
  if (filter.min != null || filter.max != null) n++;
  if (props.kind === 'crypto' && filter.cat >= 0) n++;
  if (props.kind === 'system' && filter.kind !== 'all') n++;
  if (hasTimeRange.value) n++;
  if (props.kind === 'net') n += Number(!!filter.protocol) + Number(!!filter.operation) + Number(!!filter.peer.trim());
  return n;
});
const filterActive = computed(() => !!(filter.q.trim() || advCount.value));
function resetFilter() {
  filter.q = ''; filter.min = null; filter.max = null; filter.cat = -2; filter.kind = 'all';
  filter.protocol = ''; filter.operation = ''; filter.peer = '';
  clearTimeRange();
}
function makeExportIntent(): ExportIntent | null {
  if (!store.chosenPkg || filterError.value) return null;
  const device = selectedDevice.value, pkg = store.chosenPkg;
  return {
    epoch: contextEpoch,
    source: { connectionId: store.selectedDeviceKey, address: device?.address || store.selectedDeviceKey,
      label: device?.label || store.selectedDeviceKey, identitySource: device?.identitySource || 'connection',
      bundleId: pkg, appName: store.apps.find(a => a.bundleId === pkg)?.name || pkg,
      board: props.kind, clientOrigin: location.origin },
    selection: { scope: 'loaded-matches', sourceMode: isHistoricalMode.value ? 'loaded-timeline' : filter.paused ? 'paused-buffer' : 'live-buffer',
      pageNumber: pageNumber.value, pageSize: capDisplayCap.value, beforeSeq: currentBeforeSeq.value,
      selectedEventSeq: sel.value, requestedAt: new Date().toISOString(), filtersApplied: true },
    filters: filterSnapshot(), page: copyExportRecords(rows.value),
    loaded: copyExportRecords(applyClientFilter(rawSource.value)),
    categories: serverCategories(),
  };
}
function fitExportMenu() {
  if (typeof window === 'undefined' || !exportOpen.value) return;
  const menu = document.querySelector('.export-options');
  if (menu) exportMaxHeight.value = Math.max(0, Math.min(window.innerHeight * .65, window.innerHeight - menu.getBoundingClientRect().top - 12)) + 'px';
}
async function openExport() {
  if (exportBusy.value) { exportOpen.value = true; return; }
  if (exportOpen.value) { exportOpen.value = false; return; }
  exportIntent.value = makeExportIntent(); exportError.value = ''; exportProgress.value = '';
  exportScope.value = 'current-page'; exportOpen.value = !!exportIntent.value;
  await nextTick(); fitExportMenu();
}
function cancelExport() {
  exportRequest++; exportController?.abort(); exportController = null;
  if (exportBusy.value) exportProgress.value = '已取消，未生成下载文件';
  exportBusy.value = false;
}
async function closeExport() {
  if (exportBusy.value) cancelExport();
  exportOpen.value = false;
  await nextTick(); (document.querySelector('.capture-more-trigger') as HTMLElement | null)?.focus();
}
async function beginExport(scope = exportScope.value) {
  const intent = exportIntent.value;
  if (!intent || intent.epoch !== contextEpoch || exportBusy.value) return;
  const request = ++exportRequest, controller = new AbortController(); exportController = controller;
  const current = () => intent.epoch === contextEpoch && request === exportRequest && !controller.signal.aborted;
  exportBusy.value = true; exportError.value = ''; exportProgress.value = '正在准备…';
  try {
    let items = scope === 'current-page' ? intent.page : intent.loaded;
    let coverage: ArchiveCoverage | null = null;
    const selection = { ...intent.selection, scope, filtersApplied: scope !== 'app-archive' };
    if (scope === 'archive-matches' || scope === 'app-archive') {
      selection.sourceMode = 'archive-read';
      const result = await readSharedArchive({
        bundleId: intent.source.bundleId, deviceId: intent.source.connectionId,
        categories: scope === 'app-archive' ? undefined : intent.categories.split(',').filter(Boolean).map(Number),
        matches: scope === 'app-archive' ? () => true : eventMatcher(intent.filters, true, recordSearchText),
        current, signal: controller.signal,
        progress: p => { if (current()) exportProgress.value = `已读 ${p.pages} 页 / ${p.scanned} 条，匹配 ${p.matched} 条`; },
      });
      items = result.events; coverage = result.coverage;
    }
    if (!current()) return;
    const output = exportEnvelope(intent.source, selection, intent.filters, items, coverage);
    const text = JSON.stringify(output, null, 2);
    if (new TextEncoder().encode(text).byteLength > ARCHIVE_BUDGET.maxBytes) throw Error('文件达到字节预算，未生成下载文件');
    if (!current()) return;
    const blob = new Blob([text], { type: 'application/json' }), a = document.createElement('a');
    const url = URL.createObjectURL(blob); a.href = url;
    a.download = exportFilename(intent.source, selection);
    document.body.appendChild(a);
    try { a.click(); } finally { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000); }
    exportProgress.value = `已生成 ${items.length} 条的下载文件，请检查浏览器下载`;
    toast(exportProgress.value);
  } catch (error) {
    if (current()) { exportError.value = error instanceof Error ? error.message : '导出失败'; exportProgress.value = ''; }
  } finally {
    if (request === exportRequest && intent.epoch === contextEpoch) { exportBusy.value = false; exportController = null; }
  }
}
function downloadView() {
  if (exportBusy.value) return;
  const intent = makeExportIntent();
  if (!intent?.loaded.length) { toast('没有可导出的记录'); return; }
  if (!confirm(`导出可能包含密钥、明文或网络内容；只包含当前筛选后已加载的 ${intent.loaded.length} 条记录。继续？`)) return;
  exportIntent.value = intent;
  void beginExport('loaded-matches');
}
function clearView() {
  const pkg = store.chosenPkg;
  if (!confirm(`清空当前已加载列表？（不删设备上的记录）\n${pkg ? '当前应用 ' + pkg : ''}`)) return;
  const ids = new Set(rows.value.map(c => c.seq));
  for (const seq of ids) clearedSeqs.value.add(seq);
  capRemoveWhere(c => ids.has(c.seq));
  retainedItems.value = retainedItems.value.filter(c => !ids.has(c.seq));
  if (pagedItems.value) pagedItems.value = pagedItems.value.filter(c => !ids.has(c.seq));
  if (frozenSource.value) frozenSource.value = frozenSource.value.filter(c => !ids.has(c.seq));
  timelineWarning.value = '';
  const n = ids.size;
  resetDetailAndReading();
  toast(`已清空显示 ${n} 条`);
}

// 弹层外部点击关闭
function onDocClick(e: MouseEvent) {
  if (!(e.target as HTMLElement).closest('.export-wrap,.capture-more-menu,.capture-more-trigger') && !exportBusy.value) exportOpen.value = false;
}
const MORE_OPTS = computed(() => [
  { label: '导出已加载记录', key: 'export', disabled: exportBusy.value || !store.chosenPkg || !!filterError.value },
  { label: '清空显示', key: 'clear', disabled: exportBusy.value },
]);
function onMoreSelect(key: string) {
  moreOpen.value = false;
  if (key === 'export') downloadView();
  else if (key === 'archive') { void openExport(); exportScope.value = 'archive-matches'; }
  else if (key === 'tool-probes') toolProbesExpanded.value = !toolProbesExpanded.value;
  else if (key === 'clear' && !exportBusy.value) clearView();
}
async function loadEarlier() { moreOpen.value = false; await prevPage(); }

// ---- 分栏拖动 ----
const listWidth = ref(0); // 0 = CSS 默认宽度
const dragging = ref(false);
function startDrag(e: MouseEvent) {
  e.preventDefault();
  const ws = (e.target as HTMLElement).parentElement!;
  const rect = ws.getBoundingClientRect();
  const move = (ev: MouseEvent) => {
    dragging.value = true;
    let w = ev.clientX - rect.left;
    w = Math.max(220, Math.min(Math.floor(rect.width * 0.7), rect.width - 260, w));
    listWidth.value = w;
  };
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    dragging.value = false;
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}

function onSearchShortcut(e: KeyboardEvent) {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || modalOpen.value || advOpen.value || moreOpen.value || exportOpen.value) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
  e.preventDefault(); searchInput.value?.focus();
}
function addActiveHandlers() {
  if (modalOpen.value) return;
  document.addEventListener('keydown', onSearchShortcut);
  document.addEventListener('click', onDocClick);
  if (typeof window !== 'undefined') window.addEventListener('resize', fitExportMenu);
}
function removeActiveHandlers() {
  document.removeEventListener('keydown', onSearchShortcut);
  document.removeEventListener('click', onDocClick);
  if (typeof window !== 'undefined') window.removeEventListener('resize', fitExportMenu);
}
function suspendBoard() {
  captureReadingPosition(); boardActive = false; contextEpoch++; restoreRequest++;
  cancelPage(); cancelExport(); moreOpen.value = false; exportOpen.value = false; exportIntent.value = null; advOpen.value = false;
  removeActiveHandlers();
}
watch(modalOpen, open => {
  if (open) { captureReadingPosition(); removeActiveHandlers(); moreOpen.value = false; advOpen.value = false; cancelExport(); exportOpen.value = false; exportIntent.value = null; }
  else if (boardActive) { addActiveHandlers(); void restoreReadingPosition(); }
});
onMounted(addActiveHandlers);
onActivated(() => { boardActive = true; addActiveHandlers(); void restoreReadingPosition(); });
onDeactivated(suspendBoard);
onUnmounted(suspendBoard);
watch([() => store.selectedDeviceKey, () => store.chosenPkg, () => props.kind,
  () => selectedDevice.value?.preferenceKey || store.selectedDeviceKey], () => {
  contextEpoch++; cancelPage(); cancelExport(); moreOpen.value = false; followLatest.value = true;
  exportOpen.value = false; exportIntent.value = null; pageError.value = ''; exportError.value = '';
  resetDetailAndReading();
  cursorStack.value = []; currentBeforeSeq.value = null; pagedItems.value = null;
  retainedItems.value = []; blockedStoreSource = store.capItems; historyGenerationKey = null; timelineWarning.value = '';
  frozenSource.value = filter.paused ? [] : null;
  clearedSeqs.value = new Set(); lastObservedSeq = 0; newCount.value = 0;
}, { flush: 'sync' });
// A historical server page narrowed to one system kind must not survive a changed server query.
watch(() => filter.kind, () => {
  if (props.kind !== 'system') return;
  cancelPage(); cursorStack.value = []; currentBeforeSeq.value = null; pagedItems.value = null; retainedItems.value = []; timelineWarning.value = ''; retainRecords(store.capItems); pageError.value = ''; resetDetailAndReading();
}, { flush: 'sync' });

// 骨架屏开关：初次加载 / 切应用 / 翻历史页时，列表有行就保留旧行，没有才铺骨架
const showSkeleton = computed(() => {
  if (!store.chosenPkg) return false;
  if (store.capLoading || pageLoading.value) return !rows.value.length;
  return false;
});
const emptyText = computed(() => {
  if (!store.chosenPkg) return '先在顶部选择应用。';
  if (pageLoading.value) return '正在读取分页记录…';
  if (filterError.value) return filterError.value;
  if (pageError.value) return pageError.value;
  if (filter.paused && !isHistoricalMode.value && frozenSource.value !== null && !frozenSource.value.some(matchesPanel))
    return '暂停快照中没有当前类型记录；继续刷新可查看新记录。';
  if (hiddenMatching.value > 0) return `${hiddenMatching.value} 条已加载记录被显示规则隐藏。`;
  if (filterActive.value) return '当前已加载窗口没有符合筛选条件的记录。';
  if (isHistoricalMode.value && !pagedHasMore.value && currentBeforeSeq.value === null && !rawSource.value.length && !clearedSeqs.value.size)
    return '本次读取：当前设备此板块没有保留记录。';
  if (store.wsState === 'fail' || selectedDevice.value?.online === false) return '连接暂不可用，当前已加载窗口中没有这类记录；可在恢复连接后重试读取保留记录。';
  if (props.kind === 'crypto') return '当前已加载窗口没有加解密记录；不代表设备保留的归档为空。';
  if (props.kind === 'net') return '当前已加载窗口没有网络记录；不代表设备保留的归档为空。';
  if (props.kind === 'keychain') return '当前已加载窗口没有 Keychain 记录；不代表设备保留的归档为空。';
  return '当前已加载窗口没有系统记录；不代表设备保留的归档为空。';
});
const listFootLeft = computed(() => {
  if (pageLoading.value) return '读取中…';
  if (isHistoricalMode.value) return `已加载历史窗口 · ${filter.paused ? '刷新已暂停' : pagedHasMore.value ? '向上滚动加载更早' : '设备未返回更早记录'}${filterActive.value ? ' · 筛选已加载记录' : ''}`;
  if (filterActive.value) return filter.paused ? '已暂停 · 筛选已加载记录' : '筛选已加载记录';
  if (historyOnly.value) return filter.paused ? '仅历史入口 · 刷新已暂停' : '仅历史入口 · 刷新已存记录';
  return filter.paused ? '已暂停刷新' : (store.wsState === 'live' ? '实时刷新中' : '等待连接');
});

function cryptoRow(c: DhEvent) {
  const v = cryptoView(c);
  return { ...v, cc: catClass(c) };
}
// 页面内不再画标题（侧栏高亮 + Tab 标题表达当前板块），保留一个视觉隐藏的 h1 给读屏与大纲。
const BOARD_LABEL: Record<string, string> = { crypto: '加解密', system: '系统', net: '网络', keychain: 'Keychain' };
const searchPlaceholder = computed(() =>
  props.kind === 'crypto' ? '搜索 #序号、算法或预览' : '搜索 #序号、操作或预览');
</script>

<template>
  <div class="cap-view adh-reference-records" @keydown.esc="onEscape">
    <h1 class="sr-only">{{ BOARD_LABEL[kind] }}</h1>
    <div class="filters" role="group" aria-label="日志浏览工具栏">
      <div class="toolbar-main capture-list-head">
        <div class="toolbar-search capture-toolbar-left">
          <n-input ref="searchInput" v-model:value="filter.q" size="small" clearable :placeholder="searchPlaceholder"
            class="toolbar-search-input">
            <template #prefix><n-icon :component="SearchOutline" class="search-ico" /></template>
            <template #suffix><kbd class="search-key" aria-hidden="true">/</kbd></template>
          </n-input>
          <div class="menu-wrap filter-wrap">
            <n-button size="small" :secondary="!advCount" :type="advCount ? 'primary' : 'default'"
              :aria-expanded="advOpen" @click="advOpen = !advOpen">
              <n-icon :component="FilterOutline" size="14" />筛选<template v-if="advCount"> · {{ advCount }}</template>
            </n-button>

          </div>
          <span class="log-summary" :title="countTitle">{{ countText }}</span>
        </div>
        <div class="toolbar-actions capture-toolbar-right">
          <n-button v-if="props.kind === 'net'" size="small" :aria-expanded="probeOpen" @click="probeVisited = true; probeOpen = !probeOpen">主动探针</n-button>
          <n-button v-if="hiddenHooks.size" size="small" text @click="openDisplayPreferences">显示筛选 · {{ hiddenHooks.size }}</n-button>
          <div class="export-wrap">
            <section v-if="exportOpen && exportIntent" class="export-options" :style="{ maxHeight: exportMaxHeight }" aria-label="事件导出" @keydown.esc.stop.prevent="closeExport">
              <strong>归档导出</strong>
              <small class="export-target">{{ exportIntent.source.label }} · {{ exportIntent.source.appName }}</small>
              <label>范围<select v-model="exportScope" :disabled="exportBusy" aria-label="导出范围">
                <option value="current-page">当前已加载窗口 · {{ exportIntent.page.length }} 条</option>
                <option value="loaded-matches">已加载匹配 · {{ exportIntent.loaded.length }} 条</option>
                <option value="archive-matches">本板块可用归档 · 按当前条件</option>
                <option value="app-archive">当前 App 可用归档 · 不应用筛选</option>
              </select></label>
              <small>JSON · 包含原始字段、来源、筛选与读取范围</small>
              <small>目标、条件和本地记录按打开时固定。归档只含当前保留范围，多次读取并非原子快照。</small>
              <p v-if="exportProgress" role="status">{{ exportProgress }}</p>
              <p v-if="exportError" class="capture-error" role="alert">{{ exportError }}</p>
              <div class="export-actions">
                <n-button v-if="!exportBusy" size="small" type="primary" @click="beginExport()">生成下载文件</n-button>
                <n-button v-else size="small" @click="cancelExport">取消读取</n-button>
                <n-button size="small" text @click="closeExport">关闭</n-button>
              </div>
            </section>
          </div>
          <label class="capture-refresh" title="只更新列表，不控制采集"><n-switch size="small" :value="!filter.paused" aria-label="实时更新列表" @update:value="(value: boolean) => filter.paused = !value" /><span>实时更新</span></label>
          <span class="capture-toolbar-divider" aria-hidden="true"></span>
          <n-button size="small" :disabled="pageLoading || (!filter.paused && !isHistoricalMode && followLatest && !newCount)" title="退出历史窗口并回到最新记录；已加载历史缓存将重置" @click="jumpLatest"><template #icon><n-icon :component="ArrowDownOutline" /></template>跳到最新</n-button>
          <n-popover v-model:show="moreOpen" trigger="click" placement="bottom-end" :show-arrow="false" class="capture-more-menu">
            <template #trigger><n-button size="small" class="capture-more-trigger" aria-label="记录列表操作" :aria-expanded="moreOpen">⋯</n-button></template>
            <div class="capture-more-body">
              <label class="capture-batch-field"><span>每批加载条数</span><n-select :value="capDisplayCap" size="small" aria-label="每批加载条数" :options="DISPLAY_CAPS.map(cap => ({label:cap+' 条/批',value:cap}))" @update:value="onPageCapChange" /></label>
              <n-button size="small" :disabled="!canPrevPage" @click="loadEarlier">{{ pageLoading ? '正在加载…' : canPrevPage ? '加载更早记录' : '没有更早记录' }}</n-button>
              <n-button v-if="toolProbeCount" size="small" text :aria-pressed="toolProbesExpanded" :aria-label="toolProbesExpanded?'隐藏工具相关记录':'显示工具相关记录'" title="按地址/路径归类，可能包含 App 自身行为；仅影响列表显示。" @click="onMoreSelect('tool-probes')">{{ toolProbesExpanded?'隐藏工具相关记录':'显示工具相关记录' }} · {{ toolProbeCount }}</n-button>
              <n-button size="small" text :disabled="exportBusy || !store.chosenPkg || !!filterError" @click="onMoreSelect('archive')">归档导出…</n-button>
              <div class="capture-more-actions"><n-button v-for="item in MORE_OPTS" :key="item.key" size="small" text :disabled="item.disabled" :type="item.key==='clear'?'error':'default'" @click="onMoreSelect(item.key)">{{ item.label }}</n-button></div>
            </div>
          </n-popover>
        </div>
      </div>
    </div>
    <n-modal v-model:show="advOpen" preset="card" title="筛选" aria-label="筛选" size="small" content-scrollable
      style="width:min(430px, calc(100vw - 28px));max-height:calc(100dvh - 40px)">
            <section class="advanced-filters" :hidden="!advOpen">
              <fieldset v-if="kind === 'system'" class="system-filter">
                <legend>活动类型</legend>
                <n-radio-group v-model:value="filter.kind" size="small">
                  <n-radio-button v-for="[k, l] in SYS_KINDS" :key="k" :value="k">{{ l }}</n-radio-button>
                </n-radio-group>
              </fieldset>
              <label v-if="kind === 'crypto'" class="filter-field">分类
                <n-select v-model:value="filter.cat" size="small" class="cat-select" :options="[
                    { label: '全部', value: -2 }, { label: '摘要', value: 0 }, { label: 'HMAC', value: 1 },
                    { label: '对称', value: 2 }, { label: '非对称', value: 3 }, { label: '密钥派生', value: 8 },
                  ]" />
              </label>
              <div v-if="kind === 'net'" class="network-fields">
                <label>协议 / 入口<select v-model="filter.protocol" aria-label="网络协议或入口">
                  <option v-for="p in NETWORK_PROTOCOLS" :key="p.value" :value="p.value">{{ p.label }}</option>
                </select></label>
                <label>操作<n-input v-model:value="filter.operation" size="small" clearable placeholder="精确操作，如 GET / connect" /></label>
                <label>主机 / 对端<n-input v-model:value="filter.peer" size="small" clearable placeholder="主机或地址包含…" /></label>
                <small>仅使用记录提供的元数据；未提供的主机不会从载荷猜测。</small>
              </div>
              <div class="size-filter">
                <label>输入大小</label>
                <n-input-number v-model:value="filter.min" size="small" :min="0" placeholder="0" :show-button="false" :input-props="{ 'aria-label': '最小输入字节数' }" class="size-num" />
                <span class="sep">—</span>
                <n-input-number v-model:value="filter.max" size="small" :min="0" placeholder="不限" :show-button="false" :input-props="{ 'aria-label': '最大输入字节数' }" class="size-num" />
                <span class="unit">B</span>
              </div>
              <fieldset class="time-filter">
                <legend>时间范围</legend>
                <div class="time-quick">
                  <n-button size="tiny" @click="setQuickMinutes(1)">近 1 分钟</n-button>
                  <n-button size="tiny" @click="setQuickMinutes(5)">近 5 分钟</n-button>
                  <n-button size="tiny" @click="setQuickMinutes(30)">近 30 分钟</n-button>
                  <n-button v-if="hasTimeRange" size="tiny" tertiary @click="clearTimeRange">清除</n-button>
                </div>
                <div class="time-inputs">
                  <n-date-picker v-model:value="fromMs" type="datetime" size="small" clearable
                    placeholder="开始时间" />
                  <span class="sep">至</span>
                  <n-date-picker v-model:value="toMs" type="datetime" size="small" clearable
                    placeholder="结束时间" />
                </div>
              </fieldset>
            </section>
      <template #footer><div class="filter-modal-footer"><n-button text size="small" type="primary" :disabled="!filterActive" @click="resetFilter">重置筛选</n-button><n-button size="small" type="primary" @click="advOpen = false">完成</n-button></div></template>
    </n-modal>
    <WebKitProbePanel v-if="props.kind === 'net' && probeVisited" v-show="probeOpen" :visible="probeOpen" />
    <p v-if="filterError || pageError || timelineWarning" class="capture-error query-error" role="alert">{{ filterError || pageError || timelineWarning }}</p>

    <div class="workspace capture-workspace" :class="{ 'compact-captures': panelDisplay.density === 'compact', 'detail-open': sel !== null, 'no-results': !showSkeleton && sel === null && !displayRows.length }">
      <div class="list-pane" :style="listWidth ? { width: listWidth + 'px' } : undefined">
        <div class="new-banner" :class="{ show: newCount > 0 }">
          <span>{{ newCount }} 条新记录</span>
          <n-button text size="tiny" type="primary" @click="jumpLatest">跳到最新</n-button>
        </div>

        <div v-if="sel === null && displayRows.length" class="ledger-head adh-grid" aria-hidden="true"><span>序号</span><span>{{ HEAD_LABELS[kind][0] }}</span><span>{{ HEAD_LABELS[kind][1] }}</span><span>{{ HEAD_LABELS[kind][2] }}</span><span>时间</span></div>
        <div class="cap-list" ref="listElement" :id="LIST_ID[kind]" tabindex="0" :aria-busy="store.capLoading || pageLoading" @scroll="onScroll">
          <template v-if="showSkeleton">
            <div v-for="i in 8" :key="'sk' + i" class="row sk-row" aria-hidden="true">
              <div class="sk-line sk-a"></div>
              <div class="sk-line sk-b"></div>
            </div>
          </template>
          <template v-else>
          <div v-if="hasTimeRange" class="ex-note time-banner">
            <span>时间筛选已启用</span>
            <n-button text size="small" type="primary" @click="clearTimeRange">切回实时</n-button>
          </div>
          <div v-for="c in displayRows" :key="c.seq" :data-event-seq="c.seq" class="row"
            :class="[`cat-${catClass(c)}`, { selected: sel === c.seq, 'crypto-row': isCryptoEvent(c) }]"
            role="button" tabindex="0" @keydown.enter.prevent="selectRow(c)" @keydown.space.prevent="selectRow(c)" @click="selectRow(c)">
            <template v-if="isCryptoEvent(c)">
              <div class="top">
                <span class="seq">#{{ c.seq }}</span>
                <span class="algo record-title" :data-title-source="cryptoRow(c).titleSource">{{ cryptoRow(c).title }}</span>
                <span v-if="cryptoRow(c).direction" class="op">{{ cryptoRow(c).direction }}</span>
                <span v-if="cryptoRow(c).sizeLabel" class="sizes">{{ cryptoRow(c).sizeLabel }}</span>
                <span v-if="cryptoRow(c).hasKey" class="mark">有密钥</span>
                <span class="ts">{{ fmtTime(c.timeMs) }}</span>
              </div>
              <div class="subline">
                <span class="preview" :class="{ 'preview-absent': !cryptoRow(c).preview }">{{ cryptoRow(c).preview || capturePreviewPlaceholder(c) }}</span>
                <span v-if="cryptoRow(c).hook" class="hook">{{ cryptoRow(c).hook }}</span>
              </div>
            </template>
            <template v-else>
              <div class="top">
                <span class="seq">#{{ c.seq }}</span>
                <span class="pill" :class="catClass(c)">{{ CATLABEL[catClass(c)] }}</span>
                <span class="algo record-title" :data-title-source="nativeEventTitle(c).source" :title="nativeEventTitle(c).text">{{ systemRow(c).method }}</span>
                <span class="op">{{ systemRow(c).result }}</span>
                <span class="ts">{{ fmtTime(c.timeMs) }}</span>
              </div>
              <div class="lens" :title="rowLens(c)">{{ rowLens(c) }}</div>
              <div v-if="c.preview && ![4, 5, 6].includes(c.category)" class="preview">{{ c.preview }}</div>
            </template>
          </div>
          <div v-if="!displayRows.length" class="empty-row" role="status">
            <p>{{ rows.length && toolProbeCount && !toolProbesExpanded ? '当前窗口的记录已按显示规则收起。' : emptyText }}</p>
            <div v-if="store.chosenPkg && !filterError" class="capture-empty-actions" role="group" aria-label="当前已加载窗口操作">
              <n-button v-if="filter.paused" text size="small" @click="filter.paused=false">继续刷新</n-button>
              <n-button v-if="filterActive" text size="small" @click="resetFilter">重置筛选</n-button>
              <n-button v-else-if="!filter.paused && !rows.length && !hiddenMatching" text size="small" :disabled="pageLoading || store.capLoading || !store.selectedDeviceKey" @click="loadServerPage(null)">读取设备保留记录</n-button>
              <n-button v-if="toolProbeCount && !toolProbesExpanded" text size="small" title="按地址/路径归类，可能包含 App 自身行为；仅影响列表显示。" @click="onMoreSelect('tool-probes')">查看已隐藏记录</n-button>
              <n-button text size="small" @click="moreOpen=true">记录操作</n-button>
            </div>
          </div>
          </template>
        </div>
        <div v-if="canPrevPage || canNextPage || rows.length || isHistoricalMode" class="capture-list-foot">
          <span>{{ listFootLeft }}<span v-if="pagePosition" class="raw-page-position"> · {{ pagePosition }}</span></span>

        </div>
      </div>

      <div class="splitter" :class="{ dragging }" @mousedown="startDrag"></div>

      <section class="capture-detail-shell">
        <div class="capture-detail-nav">
          <n-button quaternary size="small" @click="closeDetail">‹ 返回列表</n-button>
        </div>
        <div class="detail-pane" ref="detailElement" @scroll="onDetailScroll">
          <CapDetail v-if="selDetail" :detail="selDetail" @hide="hideLike" />
          <div v-else class="detail-empty detail-placeholder">
            选择一条记录查看详情
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style src="../capture-reference.css"></style>
<style scoped>
.cap-list { outline: none; }
.cap-view > .filters { position: relative; }
.export-wrap { position: static; }
.export-options { position: absolute; right: 12px; top: calc(100% + 6px); z-index: 85;
  width: min(360px, calc(100% - 24px)); max-height: min(65dvh, 460px); box-sizing: border-box;
  display: grid; gap: 10px; overflow: auto; padding: 12px; border: 1px solid var(--line);
  background: var(--surface); border-radius: 6px; color: var(--ink); }
.export-options label, .network-fields label { display: grid; gap: 5px; min-width: 0; }
.export-options select, .network-fields select { width: 100%; min-height: 32px; min-width: 0;
  background: var(--bg); color: var(--ink); border: 1px solid var(--line); border-radius: 4px; padding: 4px 6px; }
.export-options select:focus-visible, .network-fields select:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.export-options small, .network-fields small { color: var(--ink-2); line-height: 1.5; overflow-wrap: anywhere; }
.export-target { overflow-wrap: anywhere; }
.export-actions { display: flex; align-items: center; gap: 10px; }
.export-options p { margin: 0; overflow-wrap: anywhere; font-size: 12px; }
.network-fields { display: grid; gap: 10px; }
.capture-error { color: var(--danger); font-size: 12px; }
.query-error { margin: 0; padding: 6px 12px; }

.sk-row { pointer-events: none; }
.sk-line {
  height: 11px;
  border-radius: 4px;
  background: linear-gradient(90deg, rgba(255,255,255,.05) 25%, rgba(255,255,255,.11) 50%, rgba(255,255,255,.05) 75%);
  background-size: 200% 100%;
  animation: sk-shimmer 1.25s ease-in-out infinite;
}
.sk-a { width: 62%; }
.sk-b { width: 84%; margin-top: 10px; }
@keyframes sk-shimmer { to { background-position: -200% 0; } }
.detail-placeholder { min-height: 62vh; display: grid; place-items: center; padding: 0; }
.toolbar-search-input { flex: 1; min-width: 160px; }
.search-ico { font-size: 14px; opacity: 0.55; }
.capture-list-foot { flex-wrap: wrap; }
.pager-controls {
  display: flex;
  flex-wrap: wrap;
  margin-left: auto;
  align-items: center;
  gap: 6px;
}
.page-cap-select { width: 96px; }
.cat-select { width: 110px; }
.size-num { width: 112px; min-width: 112px; flex: 0 0 112px; }
.time-filter {
  border: 0;
  padding: 0;
  margin: 10px 0 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.time-filter legend {
  font-size: 12px;
  opacity: 0.78;
  margin-bottom: 2px;
}
.time-quick {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.time-inputs {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.time-inputs :deep(.n-date-picker) { flex: 1; min-width: 150px; }
.time-banner {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
</style>
