<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { store } from '../store';
import { getImages, searchSymbols, type SymbolsImage } from '../api';

const images = ref<SymbolsImage[]>([]), selected = ref<number | null>(null);
const imageFilter = ref(''), query = ref(''), appliedQuery = ref('');
const symbols = ref<string[]>([]), total = ref(0);
const imagesLoading = ref(false), symbolsLoading = ref(false);
const imagesError = ref(''), symbolsError = ref('');
let active = true, epoch = 0, symbolRequest = 0;
let imageController: AbortController | null = null, symbolController: AbortController | null = null;
const selectedImage = computed(() => images.value.find(image => image.idx === selected.value));
const visibleImages = computed(() => {
  const text = imageFilter.value.trim().toLocaleLowerCase();
  return text ? images.value.filter(image => image.name.toLocaleLowerCase().includes(text)) : images.value;
});
const hasUnappliedQuery = computed(() => query.value.trim() !== appliedQuery.value);
function targetKey() {
  const device = store.devices.find(item => item.key === store.selectedDeviceKey);
  return JSON.stringify([store.selectedDeviceKey, store.chosenPkg, device?.preferenceKey || store.selectedDeviceKey]);
}
function cancelSymbols() { symbolRequest++; symbolController?.abort(); symbolController = null; symbolsLoading.value = false; }
function invalidate() { epoch++; imageController?.abort(); imageController = null; cancelSymbols(); }
function clearResults() {
  images.value = []; selected.value = null; symbols.value = []; total.value = 0;
  imagesError.value = ''; symbolsError.value = ''; imagesLoading.value = false;
}
async function loadSymbols() {
  const image = selectedImage.value, device = store.selectedDeviceKey, bundle = store.chosenPkg;
  cancelSymbols(); symbols.value = []; total.value = 0; symbolsError.value = '';
  if (!active || !image || !device || !bundle || store.deviceSelecting) return;
  const request = symbolRequest, generation = epoch, target = targetKey(), text = query.value.trim();
  const controller = new AbortController(); symbolController = controller; symbolsLoading.value = true;
  const current = () => active && request === symbolRequest && generation === epoch && target === targetKey()
    && selectedImage.value?.idx === image.idx && selectedImage.value?.name === image.name;
  try {
    const reply = await searchSymbols(bundle, text, image.idx, device, controller.signal);
    if (!current()) return;
    if (reply.error) throw Error(reply.error);
    if (reply.idx !== image.idx || reply.name !== image.name) throw Error('进程模块已变化，请刷新模块列表。');
    if (!Array.isArray(reply.symbols) || reply.symbols.some(name => typeof name !== 'string')
      || !Number.isSafeInteger(reply.shown) || reply.shown !== reply.symbols.length
      || !Number.isSafeInteger(reply.total) || reply.total < reply.shown)
      throw Error('导入符号响应不完整，请重试。');
    symbols.value = reply.symbols; total.value = reply.total; appliedQuery.value = text;
  } catch (error) {
    if (current()) symbolsError.value = error instanceof Error ? error.message : '读取导入符号失败';
  } finally {
    if (current()) { symbolsLoading.value = false; symbolController = null; }
  }
}
async function refreshImages() {
  const previous = selectedImage.value, device = store.selectedDeviceKey, bundle = store.chosenPkg;
  invalidate(); clearResults();
  if (!active || !device || !bundle || store.deviceSelecting) return;
  const generation = epoch, target = targetKey(), controller = new AbortController();
  imageController = controller; imagesLoading.value = true;
  const current = () => active && generation === epoch && target === targetKey();
  try {
    const reply = await getImages(bundle, device, controller.signal);
    if (!current()) return;
    if (reply.error) throw Error(reply.error);
    if (!Array.isArray(reply.images) || reply.images.some(image => !Number.isSafeInteger(image.idx) || image.idx < 0
      || typeof image.name !== 'string' || !image.name || !Number.isSafeInteger(image.imports) || image.imports < 0)
      || new Set(reply.images.map(image => image.idx)).size !== reply.images.length)
      throw Error('进程模块响应不完整，请重试。');
    images.value = reply.images;
    selected.value = (reply.images.find(image => image.idx === previous?.idx && image.name === previous.name)
      ?? reply.images.find(image => image.main) ?? reply.images[0])?.idx ?? null;
    imagesLoading.value = false;
    await loadSymbols();
  } catch (error) {
    if (current()) imagesError.value = error instanceof Error ? error.message : '读取进程模块失败';
  } finally {
    if (current()) { imagesLoading.value = false; imageController = null; }
  }
}
async function selectImage(image: SymbolsImage) {
  if (imagesLoading.value || selected.value === image.idx) return;
  selected.value = image.idx; await loadSymbols();
}
watch([() => store.selectedDeviceKey, () => store.chosenPkg, () => store.deviceSelecting,
  () => store.devices.find(device => device.key === store.selectedDeviceKey)?.preferenceKey], () => {
  imageFilter.value = ''; query.value = ''; appliedQuery.value = ''; void refreshImages();
}, { flush: 'sync' });
onMounted(() => { void refreshImages(); });
onBeforeUnmount(() => { active = false; invalidate(); });
</script>

<template>
  <section class="symbols-pane" aria-label="符号工具">
    <h1 class="sr-only">符号</h1>
    <p v-if="!store.chosenPkg" class="tool-empty" role="status">先在顶部选择应用。</p>
    <template v-else>
      <aside class="symbol-images" aria-label="进程模块">
        <div class="symbol-toolbar"><span>{{ images.length }} 个模块</span><n-button size="small" :loading="imagesLoading" @click="refreshImages">刷新模块</n-button></div>
        <n-input v-model:value="imageFilter" size="small" clearable aria-label="过滤模块" placeholder="过滤模块名称" />
        <p v-if="imagesError" class="tool-error" role="alert">{{ imagesError }}</p>
        <div class="symbol-image-list" :aria-busy="imagesLoading">
          <p v-if="imagesLoading" class="tool-empty" role="status">正在读取进程模块…</p>
          <p v-else-if="!imagesError && !visibleImages.length" class="tool-empty" role="status">{{ images.length ? '没有匹配的模块。' : '当前进程没有可用导入表。' }}</p>
          <button v-for="image in visibleImages" :key="image.idx" type="button" class="symbol-image" :aria-pressed="selected === image.idx" :title="image.name" @click="selectImage(image)">
            <span class="symbol-image-name">{{ image.name }}</span><small>{{ image.main ? '主程序 · ' : '' }}{{ image.imports }} 个导入</small>
          </button>
        </div>
      </aside>
      <section class="symbol-detail" aria-label="导入符号">
        <div class="symbol-toolbar symbol-query">
          <n-input v-model:value="query" size="small" clearable aria-label="搜索导入符号" placeholder="搜索导入符号，如 SSL / CCCrypt / open" @keyup.enter="loadSymbols" />
          <n-button size="small" :disabled="!selectedImage" :loading="symbolsLoading" @click="loadSymbols">搜索</n-button>
        </div>
        <div v-if="selectedImage" class="symbol-result-context">
          <strong>{{ selectedImage.name }}</strong>
          <span v-if="!symbolsLoading && !symbolsError">{{ symbols.length }} / {{ total }} 个{{ appliedQuery ? `包含「${appliedQuery}」的` : '' }}导入符号</span>
        </div>
        <p v-if="hasUnappliedQuery && !symbolsLoading" class="symbol-hint">关键词已修改，按 Enter 搜索。</p>
        <p v-if="symbolsError" class="tool-error" role="alert">{{ symbolsError }}</p>
        <p v-else-if="symbolsLoading" class="tool-empty" role="status">正在读取导入符号…</p>
        <div v-else-if="selectedImage" class="symbol-results">
          <p v-if="!symbols.length" class="tool-empty" role="status">没有匹配的导入符号。</p>
          <ol v-else class="symbol-names"><li v-for="(name, index) in symbols" :key="index"><code>{{ name }}</code></li></ol>
          <p v-if="total > symbols.length" class="symbol-hint" role="status">结果已截断，请缩小关键词范围。</p>
        </div>
        <p v-else class="tool-empty" role="status">选择模块查看它的导入符号。</p>
        <details class="symbol-help"><summary>导入符号的范围</summary><p>这里列出模块的导入表，不是全部函数或运行时 Hook 列表。静态链接函数和已缓存的函数指针不一定经过导入槽；没有列出不代表函数不存在。</p></details>
      </section>
    </template>
  </section>
</template>

<style scoped>
.symbols-pane { display:grid; grid-template-columns:minmax(190px, 29%) minmax(0, 1fr); flex:1; min-height:0; min-width:0; }
.symbol-images, .symbol-detail { display:flex; flex-direction:column; gap:10px; min-width:0; min-height:0; padding:14px; }
.symbol-images { border-right:1px solid var(--line); }
.symbol-toolbar { display:flex; align-items:center; justify-content:space-between; gap:10px; flex:none; font-size:12px; }
.symbol-query .n-input { flex:1; min-width:0; }
.symbol-image-list, .symbol-results { overflow:auto; min-height:0; flex:1; }
.symbol-image { display:flex; width:100%; flex-direction:column; gap:4px; text-align:left; padding:10px 8px; border:0; border-bottom:1px solid var(--line); border-radius:0; background:transparent; color:inherit; cursor:pointer; }
.symbol-image:hover, .symbol-image[aria-pressed="true"] { background:var(--surface); }
.symbol-image[aria-pressed="true"] { box-shadow:inset 2px 0 currentColor; }
.symbol-image:focus-visible, .symbol-help summary:focus-visible { outline:2px solid currentColor; outline-offset:-2px; }
.symbol-image-name { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; }
.symbol-image small, .symbol-hint, .symbol-result-context span { color:var(--muted); font-size:11px; }
.symbol-result-context { display:flex; flex-direction:column; gap:4px; min-width:0; }
.symbol-result-context strong { overflow-wrap:anywhere; font-size:12px; font-weight:600; }
.symbol-names { margin:0; padding:0 0 0 42px; font-size:12px; }
.symbol-names li { padding:8px 6px; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
.symbol-names code { font:12px/1.6 ui-monospace, SFMono-Regular, Consolas, monospace; user-select:text; }
.symbol-help { flex:none; color:var(--muted); font-size:11px; }
.symbol-help summary { cursor:pointer; }
.symbol-help p { max-width:65ch; line-height:1.6; margin:8px 0 0; }
.tool-empty, .tool-error, .symbol-hint { margin:0; padding:8px 0; font-size:12px; line-height:1.6; overflow-wrap:anywhere; }
.tool-error { color:var(--warning-color, #9c681d); }
@media(max-width:700px) {
  .symbols-pane { grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(150px,28dvh) minmax(0,1fr); }
  .symbol-images { border-right:0; border-bottom:1px solid var(--line); padding:10px; }
  .symbol-detail { padding:10px; }
}
</style>
