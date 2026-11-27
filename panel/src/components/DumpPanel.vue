<script setup lang="ts">
import { computed, ref, shallowRef, watch, onMounted, onBeforeUnmount } from 'vue';
import { store, toast } from '../store';
import { ApiError, ProcessToolSourceError, getAgentHealth, getDumpStatus, startDump, dumpDownloadUrl, dumpImageUrl, getDumpImages, type DumpStatus, type DumpImage, type DumpTarget } from '../api';
import { fmtSize } from '../capview';

interface DumpOrigin extends DumpTarget { bundleId: string; targetKey: string; epoch: number }
const status = ref<DumpStatus>({});
const state = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
const message = ref(''), starting = ref(false);
const images = ref<DumpImage[]>([]), imagesError = ref('');
const origin = shallowRef<DumpOrigin | null>(null);
const statusOrigin = shallowRef<DumpOrigin | null>(null), imagesOrigin = shallowRef<DumpOrigin | null>(null);
const running = computed(() => status.value.state === 'running' || status.value.state === 'dumping');
let active = true, epoch = 0, statusRequest = 0, imagesRequest = 0, startRequest = 0;
let identityController: AbortController | null = null, statusController: AbortController | null = null;
let imagesController: AbortController | null = null, startController: AbortController | null = null;
let identityPromise: Promise<DumpOrigin | null> | null = null, delayedRefresh = 0, poll = 0;

function targetKey() {
  const device = store.devices.find(item => item.key === store.selectedDeviceKey);
  return JSON.stringify([store.selectedDeviceKey, store.chosenPkg, device?.preferenceKey || store.selectedDeviceKey]);
}
function current(context: DumpOrigin) {
  return active && !store.deviceSelecting && context.epoch === epoch && context.targetKey === targetKey() && origin.value === context;
}
function invalidate() {
  epoch++; statusRequest++; imagesRequest++; startRequest++;
  for (const controller of [identityController, statusController, imagesController, startController]) controller?.abort();
  identityController = statusController = imagesController = startController = null;
  identityPromise = null; window.clearTimeout(delayedRefresh); delayedRefresh = 0;
  origin.value = statusOrigin.value = imagesOrigin.value = null;
  status.value = {}; images.value = []; starting.value = false;
  state.value = 'idle'; message.value = ''; imagesError.value = '';
}
function rejectChangedSource(context: DumpOrigin, error: unknown) {
  if (!(error instanceof ProcessToolSourceError) && !(error instanceof ApiError && error.status === 409)) return false;
  if (!current(context)) return true;
  invalidate(); state.value = 'error';
  message.value = error instanceof Error ? error.message : 'Dump 进程身份已变化，请刷新。';
  imagesError.value = message.value;
  return true;
}
async function ensureOrigin(): Promise<DumpOrigin | null> {
  if (origin.value && current(origin.value)) return origin.value;
  if (!active || !store.selectedDeviceKey || !store.chosenPkg || store.deviceSelecting) return null;
  if (identityPromise) return identityPromise;
  const deviceId = store.selectedDeviceKey, bundleId = store.chosenPkg, requestEpoch = epoch, target = targetKey();
  const controller = new AbortController(); identityController = controller;
  const stillCurrent = () => active && !store.deviceSelecting && requestEpoch === epoch && target === targetKey();
  const task = (async () => {
    try {
      const health = await getAgentHealth(deviceId, controller.signal);
      if (!stillCurrent()) return null;
      if (health.ok !== true || !Array.isArray(health.apps)) throw Error('未能确认 Dump 进程身份，请刷新。');
      const matches = health.apps.filter(app => app.bundleId === bundleId);
      if (matches.length !== 1) throw Error(matches.length ? '当前应用有多个进程，无法确定 Dump 来源。' : '当前无在线引擎；打开目标应用后重新读取。');
      const process = matches[0];
      if (!process.processGeneration || !Number.isSafeInteger(process.pid) || (process.pid ?? 0) <= 0)
        throw Error('Dump 进程身份不完整，请刷新。');
      const context = Object.freeze({ deviceId, bundleId, processGeneration: process.processGeneration, pid: process.pid!, targetKey: target, epoch: requestEpoch });
      origin.value = context;
      return context;
    } catch (error) {
      if (stillCurrent()) {
        state.value = 'error'; message.value = error instanceof Error ? error.message : '读取 Dump 进程身份失败';
        imagesError.value = message.value;
      }
      return null;
    } finally {
      if (identityController === controller) { identityController = null; identityPromise = null; }
    }
  })();
  identityPromise = task;
  return task;
}
async function refresh() {
  const context = await ensureOrigin();
  if (!context || !current(context)) return;
  statusController?.abort(); const controller = new AbortController(); statusController = controller;
  const request = ++statusRequest;
  const stillCurrent = () => current(context) && request === statusRequest;
  state.value = 'loading'; message.value = ''; status.value = {}; statusOrigin.value = null;
  try {
    const reply = await getDumpStatus(context.bundleId, context, controller.signal);
    if (!stillCurrent()) return;
    if (!reply || typeof reply.state !== 'string' || !reply.state
      || (reply.progress != null && (!Number.isInteger(reply.progress) || reply.progress < 0 || reply.progress > 100))
      || (reply.binReady != null && typeof reply.binReady !== 'boolean') || (reply.ipaReady != null && typeof reply.ipaReady !== 'boolean'))
      throw Error('Dump 状态响应不完整，请重试。');
    status.value = reply; statusOrigin.value = context; state.value = 'ready';
  } catch (error) {
    if (stillCurrent() && !rejectChangedSource(context, error)) {
      state.value = 'error'; message.value = error instanceof Error ? error.message : '读取 Dump 状态失败';
    }
  } finally { if (stillCurrent()) statusController = null; }
}
async function refreshImages() {
  const context = await ensureOrigin();
  if (!context || !current(context)) return;
  imagesController?.abort(); const controller = new AbortController(); imagesController = controller;
  const request = ++imagesRequest;
  const stillCurrent = () => current(context) && request === imagesRequest;
  images.value = []; imagesOrigin.value = null; imagesError.value = '';
  try {
    const reply = await getDumpImages(context.bundleId, context, controller.signal);
    if (!stillCurrent()) return;
    if (reply.error) throw Error(reply.error);
    if (!Array.isArray(reply.images) || reply.images.some(image => !image || typeof image.name !== 'string' || !image.name)
      || new Set(reply.images.map(image => image.name)).size !== reply.images.length)
      throw Error('Dump 模块响应不完整，请重试。');
    images.value = reply.images; imagesOrigin.value = context;
  } catch (error) {
    if (stillCurrent() && !rejectChangedSource(context, error)) imagesError.value = error instanceof Error ? error.message : '模块列表读取失败';
  } finally { if (stillCurrent()) imagesController = null; }
}
async function run(mode: 'bin' | 'ipa') {
  const context = origin.value;
  if (!context || !current(context) || starting.value || running.value || state.value !== 'ready') return;
  const controller = new AbortController(); startController = controller; const request = ++startRequest;
  const stillCurrent = () => current(context) && request === startRequest;
  starting.value = true;
  try {
    const reply = await startDump(context.bundleId, mode, context, controller.signal);
    if (!stillCurrent()) return;
    if (!reply?.started) throw Error(reply?.error || 'Dump 启动失败');
    status.value = { state: 'running', progress: 0 }; statusOrigin.value = context;
    toast(`已开始 ${mode === 'ipa' ? 'IPA' : '主二进制'} Dump`);
    window.clearTimeout(delayedRefresh);
    delayedRefresh = window.setTimeout(() => { if (current(context)) void refresh(); }, 1500);
  } catch (error) {
    if (stillCurrent() && !rejectChangedSource(context, error)) toast(error instanceof Error ? error.message : 'Dump 请求失败');
  } finally { if (stillCurrent()) { starting.value = false; startController = null; } }
}
function clickDownload(url: string, filename?: string) {
  const a = document.createElement('a'); a.href = url;
  if (filename) a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
}
function download(kind: 'bin' | 'ipa') {
  const context = statusOrigin.value;
  if (!context || !current(context) || !(kind === 'bin' ? status.value.binReady : status.value.ipaReady)) return;
  clickDownload(dumpDownloadUrl(context.bundleId, kind, context)); toast('开始下载');
}
function imageFilename(image: DumpImage, context: DumpOrigin, at = new Date()) {
  let name = image.name ?? '';
  try { name = decodeURIComponent(name); } catch { /* Native names can contain a literal percent. */ }
  name = name.replace(/\\/g, '/');
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(name)) {
    try { name = new URL(name).pathname; } catch { name = ''; }
  }
  const base = name.split(/[?#]/, 1)[0].split('/').pop() ?? '';
  const clean = base.normalize('NFKC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+|[.-]+$/g, '');
  const module = [...clean].slice(0, 40).join('') || 'module';
  // Label the bound connection without putting its address, URL credentials or token in the filename.
  let tag = 2166136261;
  for (let i = 0; i < context.deviceId.length; i++) tag = Math.imul(tag ^ context.deviceId.charCodeAt(i), 16777619);
  const device = (tag >>> 0).toString(16).padStart(8, '0');
  const time = at.toISOString().replace(/[-:.]/g, '');
  return `${module}-device-${device}-${time}.macho`;
}
function downloadImage(image: DumpImage) {
  const context = imagesOrigin.value;
  if (!context || !current(context) || !image.name || !images.value.includes(image)) return;
  const filename = imageFilename(image, context);
  clickDownload(dumpImageUrl(context.bundleId, image.name, context), filename); toast(`已发起下载 ${filename}`);
}
const stateText = computed(() => {
  const s = status.value;
  if (state.value === 'error') return message.value;
  if (state.value === 'loading') return '正在读取 Dump 状态…';
  if (s.state === 'idle' || !s.state) return '空闲';
  if (s.state === 'done') return '完成';
  if (s.error) return `失败：${s.error}`;
  // DHDumpManager publishes an integer percentage (0..100), not a fraction.
  return `${s.state}${s.stage ? ' · ' + s.stage : ''}${s.progress != null ? ` · ${s.progress}%` : ''}`;
});
function loadTarget() { invalidate(); void refresh(); void refreshImages(); }
watch([() => store.selectedDeviceKey, () => store.chosenPkg, () => store.deviceSelecting,
  () => store.devices.find(device => device.key === store.selectedDeviceKey)?.preferenceKey || store.selectedDeviceKey], loadTarget, { flush: 'sync' });
onMounted(() => {
  loadTarget(); poll = window.setInterval(() => { if (running.value && !statusController) void refresh(); }, 2000);
});
onBeforeUnmount(() => { active = false; invalidate(); window.clearInterval(poll); });
</script>

<template>
  <div class="dumppane">
    <h1 class="sr-only">Dump</h1>
    <p v-if="!store.chosenPkg" class="directory-unavailable">选择应用后对它执行解密 Dump。</p>
    <template v-else>
      <section class="dump-card">
        <div class="dump-card-head">
          <h3>任务状态</h3>
          <button type="button" class="compact-action" @click="refresh">刷新</button>
        </div>
        <p class="set-status">{{ stateText }}</p>
        <div class="dump-actions">
          <n-button size="small" type="primary" secondary :disabled="!origin || store.deviceSelecting || state !== 'ready' || starting || running" @click="run('bin')">Dump 主二进制</n-button>
          <n-button size="small" secondary :disabled="!origin || store.deviceSelecting || state !== 'ready' || starting || running" @click="run('ipa')">Dump IPA</n-button>
          <n-button v-if="status.binReady" size="small" tertiary @click="download('bin')">下载 {{ status.binName || 'bin' }}</n-button>
          <n-button v-if="status.ipaReady" size="small" tertiary @click="download('ipa')">下载 {{ status.ipaName || 'ipa' }}</n-button>
        </div>
      </section>

      <section class="dump-card">
        <div class="dump-card-head">
          <h3>App 内可导出镜像 · {{ images.length }}</h3>
          <button type="button" class="compact-action" @click="refreshImages">刷新</button>
        </div>
        <p class="set-status">仅列出当前 App bundle 内已加载的 64 位镜像，不含系统库；符号页显示整个进程的已加载模块，因此数量可能不同。</p>
        <p v-if="imagesError" class="set-status">{{ imagesError }}</p>
        <table v-if="images.length" class="directory-list-table">
          <thead><tr><th>模块</th><th>大小</th><th></th></tr></thead>
          <tbody>
            <tr v-for="img in images" :key="img.name">
              <td><span class="mono">{{ img.name }}</span><span v-if="img.encrypted" class="enc-tag">加密</span></td>
              <td>{{ fmtSize(img.size) }}</td>
              <td><button type="button" class="compact-action" @click="downloadImage(img)">下载</button></td>
            </tr>
          </tbody>
        </table>
      </section>
    </template>
  </div>
</template>

<style scoped>
.dumppane { padding: 18px 22px; overflow: auto; display: flex; flex-direction: column; gap: 14px; }
.dump-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 14px 16px;
  background: var(--surface);
}
.dump-card-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
.dump-card-head h3 { margin: 0; font-size: 13px; }
.dump-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.mono { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
</style>
