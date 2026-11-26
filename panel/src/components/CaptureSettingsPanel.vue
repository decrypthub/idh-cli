<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { store, toast } from '../store';
import { ApiError, getCaptureSettings, saveCaptureSettings, type CapturePolicy, type CaptureSettings } from '../api';
import { copyPolicy, policyChanges, mergeDraft, captureScope, rememberCaptureDraft, readCaptureDraft } from '../captureSettings';

const snapshot = ref<CaptureSettings | null>(null);
const draft = ref<CapturePolicy | null>(null), base = ref<CapturePolicy | null>(null);
const revision = ref('0'), loading = ref(false), saving = ref(false), error = ref('');
const query = ref(''), selectedGroup = ref('DIGEST'), selectedLeaf = ref('MD5'), showChanges = ref(false);
const scope = computed(() => captureScope(store.selectedDeviceKey, store.chosenPkg));
const changes = computed(() => policyChanges(base.value, draft.value));
const dirty = computed(() => changes.value.length > 0);
const conflicted = computed(() => !!snapshot.value && dirty.value && snapshot.value.revision !== revision.value);
const groups = computed(() => (snapshot.value?.catalogue ?? []).filter(group => {
  const q = query.value.trim().toLowerCase();
  return !q || `${group.title} ${group.id} ${group.methods.join(' ')}`.toLowerCase().includes(q);
}));
const group = computed(() => groups.value.find(g => g.id === selectedGroup.value) ?? groups.value[0]);
const leaves = computed(() => {
  const q = query.value.trim().toLowerCase(), g = group.value;
  if (!g) return [];
  const groupMatch = `${g.id} ${g.title}`.toLowerCase().includes(q);
  return (g.leaves ?? []).filter(leaf => !q || groupMatch || `${leaf.id} ${leaf.title} ${leaf.methods.join(' ')}`.toLowerCase().includes(q));
});
const leaf = computed(() => leaves.value.find(l => l.id === selectedLeaf.value) ?? leaves.value[0]);
const methods = computed(() => leaf.value?.methods ?? group.value?.methods ?? []);
const states: Record<string, string> = { offline: '目标未运行', unsupported_agent: '当前 Agent 未提供配置回执', observed: '已读取当前配置', inconsistent: '多个进程配置不同', pending: '已保存 · 等待进程确认', applied: '已保存 · 进程已确认' };
const status = computed(() => loading.value && !snapshot.value ? '读取中…' : snapshot.value ? states[snapshot.value.status] : '');
let generation = 0, reading = false, timer: ReturnType<typeof setInterval> | undefined;

function message(e: unknown): string {
  const code = e instanceof Error ? e.message : String(e);
  return ({ device_changed: '设备选择已变化，请切回目标后重试。', device_unavailable: '设备不可达，草稿已保留。', revision_conflict: '设备配置已被修改，草稿已保留。', capture_storage_error: '设备配置保存失败，请检查存储后重试。', invalid_capture_policy: '配置内容无效，未保存。', invalid_capture_settings: '配置请求无效，未保存。', '404 Not Found': '当前设备服务尚不支持此设置，请更新设备整包。' } as Record<string, string>)[code] ?? `操作失败：${code}`;
}
function remember() {
  rememberCaptureDraft(scope.value, dirty.value && draft.value && base.value ? { revision: revision.value, base: base.value, policy: draft.value } : null);
}
async function refresh(initial = false) {
  const bundle = store.chosenPkg, device = store.selectedDeviceKey, token = generation;
  if (!bundle || !device || reading) return;
  reading = true; if (initial) loading.value = true;
  try {
    const value = await getCaptureSettings(bundle, device);
    if (token !== generation) return;
    snapshot.value = value;
    if (!dirty.value && !saving.value && value.policy) {
      draft.value = copyPolicy(value.policy); base.value = copyPolicy(value.policy); revision.value = value.revision;
    }
    if (initial || !conflicted.value) error.value = '';
  } catch (e) { if (token === generation) error.value = message(e); }
  finally { if (token === generation) { reading = false; loading.value = false; } }
}
function toggleGroup(id: string, value: boolean) { if (draft.value && !saving.value) { draft.value.groups[id] = value; remember(); } }
function toggleLeaf(id: string, value: boolean) { if (draft.value && !saving.value) { draft.value.digests[id] = value; remember(); } }
function discard() {
  const current = snapshot.value?.policy; if (!current) return;
  draft.value = copyPolicy(current); base.value = copyPolicy(current); revision.value = snapshot.value!.revision;
  error.value = ''; showChanges.value = false; remember();
}
function rebase() {
  if (!base.value || !draft.value || !snapshot.value?.policy) return;
  draft.value = mergeDraft(base.value, draft.value, snapshot.value.policy);
  base.value = copyPolicy(snapshot.value.policy); revision.value = snapshot.value.revision;
  error.value = ''; remember();
}
async function save() {
  if (!draft.value || !dirty.value || saving.value || conflicted.value) return;
  const bundle = store.chosenPkg, device = store.selectedDeviceKey, key = scope.value, token = generation;
  const policy = copyPolicy(draft.value); saving.value = true; error.value = '';
  try {
    const result = await saveCaptureSettings(bundle, device, revision.value, policy);
    rememberCaptureDraft(key, null);
    if (token !== generation) return;
    snapshot.value = result; base.value = copyPolicy(result.policy!); draft.value = copyPolicy(result.policy!);
    revision.value = result.revision; showChanges.value = false;
    toast(result.status === 'applied' ? '配置已保存并确认' : '配置已保存，正在等待进程确认');
  } catch (e) {
    if (token !== generation) return;
    if (e instanceof ApiError && e.status === 409 && (e.payload as CaptureSettings)?.error === 'revision_conflict') snapshot.value = e.payload as CaptureSettings;
    error.value = message(e); remember();
  } finally { if (token === generation) saving.value = false; }
}
function bindingState(method: string) {
  const reports = snapshot.value?.processes ?? [];
  if (!reports.length || reports.some(p => p.bindings?.[method] === undefined)) return '未确认原函数';
  return reports.every(p => p.bindings?.[method]) ? '原函数已就绪' : '部分入口未就绪';
}
function groupState(id: string) {
  if (!draft.value?.groups[id]) return '已关闭';
  if (id === 'DIGEST') { const flags = Object.values(draft.value.digests), count = flags.filter(Boolean).length; return count === flags.length ? '全部启用' : count ? `${count}/${flags.length} 项启用` : '无启用算法'; }
  return '已启用';
}
function changeName(section: string, key: string) { return section === 'groups' ? snapshot.value?.catalogue.find(g => g.id === key)?.title ?? key : key; }
watch(scope, (key, previous) => {
  if (previous && dirty.value && draft.value && base.value) rememberCaptureDraft(previous, { revision: revision.value, base: base.value, policy: draft.value });
  generation++; reading = false; saving.value = false; snapshot.value = null; error.value = '';
  const cached = readCaptureDraft(key); draft.value = cached?.policy ?? null; base.value = cached?.base ?? null; revision.value = cached?.revision ?? '0';
  void refresh(true);
}, { immediate: true });
onMounted(() => { timer = setInterval(() => { if (document.visibilityState !== 'hidden') void refresh(); }, 2000); });
onBeforeUnmount(() => { remember(); generation++; if (timer) clearInterval(timer); });
</script>

<template>
  <section class="capture-settings" aria-label="当前应用 Hook 设置">
    <div class="capture-heading"><h3>当前应用 Hook</h3><span class="set-status" role="status">{{ status }}</span><n-button size="small" tertiary :loading="loading" @click="refresh(true)">重新读取</n-button></div>
    <p v-if="!store.chosenPkg" class="set-status">先选择要配置的应用。</p>
    <div v-if="error" class="settings-error" role="alert">{{ error }}</div>
    <div v-if="conflicted" class="settings-conflict" role="alert">设备配置已变化，未覆盖你的草稿。<n-button size="small" @click="rebase">合并草稿</n-button><n-button size="small" text @click="discard">使用设备配置</n-button></div>
    <p v-if="snapshot && !snapshot.policy" class="set-status">尚未读到目标进程的捕获配置。请启动已更新的目标 App 后重新读取。</p>
    <template v-if="snapshot && draft">
      <n-input v-model:value="query" size="small" clearable placeholder="搜索功能或绑定方法" :input-props="{ 'aria-label': '搜索 Hook 或方法' }" />
      <div class="capture-grid">
        <div class="capture-groups" aria-label="捕获功能"><div v-for="item in groups" :key="item.id" class="capture-group" :class="{ selected: item.id === group?.id }">
          <button type="button" :aria-pressed="item.id === group?.id" @click="selectedGroup = item.id; selectedLeaf = item.leaves?.[0]?.id ?? ''"><span>{{ item.title }}</span><small>{{ groupState(item.id) }}</small></button>
          <n-switch size="small" :aria-label="`启用${item.title} Hook`" :value="draft.groups[item.id]" :disabled="saving" @update:value="v => toggleGroup(item.id, !!v)" />
        </div><div v-if="!groups.length" class="set-status">没有匹配的功能或方法。</div></div>
        <div v-if="group" class="capture-detail">
          <div v-if="leaves.length" class="capture-leaves" aria-label="第二层级开关"><div v-for="item in leaves" :key="item.id" class="capture-leaf" :class="{ selected: item.id === leaf?.id }">
            <button type="button" :aria-pressed="item.id === leaf?.id" @click="selectedLeaf = item.id">{{ item.title }}</button>
            <n-switch size="small" :aria-label="`捕获 ${item.title}`" :value="draft.digests[item.id]" :disabled="saving || !draft.groups[group.id]" @update:value="v => toggleLeaf(item.id, !!v)" />
          </div></div>
          <div class="methods-title">{{ leaf?.title ?? group.title }} · 方法声明</div>
          <div v-for="method in methods" :key="method" class="capture-method"><code>{{ method }}</code><small>{{ bindingState(method) }}</small></div>
          <div v-if="group.dependencies?.length" class="set-status">生命周期依赖：{{ group.dependencies.join('、') }}</div>
        </div>
      </div>
      <div v-if="dirty" class="capture-savebar"><n-button text size="small" @click="showChanges = !showChanges">{{ changes.length }} 项未保存</n-button><span class="save-actions"><n-button size="small" :disabled="saving" @click="discard">放弃更改</n-button><n-button size="small" type="primary" :loading="saving" :disabled="conflicted" @click="save">保存配置</n-button></span></div>
      <ul v-if="dirty && showChanges" class="changes-list"><li v-for="change in changes" :key="`${change.section}:${change.key}`">{{ changeName(change.section, change.key) }}：{{ change.before ? '开' : '关' }} → {{ change.after ? '开' : '关' }}</li></ul>
      <details v-if="snapshot.processes.length" class="process-feedback"><summary>进程回执 · {{ snapshot.processes.length }}</summary><div v-for="process in snapshot.processes" :key="process.processGeneration" class="set-status">PID {{ process.pid }} · {{ process.applied ? '策略已确认' : process.supported ? '等待策略确认' : '不支持配置回执' }}<span v-if="process.mirrorPersisted === false"> · 本地镜像保存失败</span></div></details>
    </template>
  </section>
</template>

<style scoped>
.capture-settings { margin-bottom:24px; }
h3 { font-size:13px; margin:0; }
.capture-heading { display:flex; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:12px; }
.capture-heading>.n-button { margin-left:auto; }
.set-status { font-size:12px; color:var(--muted); }
.capture-grid { display:grid; grid-template-columns:minmax(180px,.75fr) minmax(0,1.6fr); gap:20px; margin-top:12px; }
.capture-group,.capture-leaf { display:flex; align-items:center; gap:8px; padding:5px 8px; border-bottom:1px solid var(--line); }
.capture-group.selected,.capture-leaf.selected { background:var(--surface); }
.capture-group button,.capture-leaf button { flex:1; min-width:0; border:0; background:transparent; color:inherit; padding:7px 0; text-align:left; font:inherit; }
.capture-group small { display:block; color:var(--muted); font-size:11px; }
.capture-leaves { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:0 12px; margin-bottom:18px; }
.capture-detail { min-width:0; }
.methods-title { font-size:12px; font-weight:600; padding:6px 0; }
.capture-method { display:flex; gap:12px; flex-wrap:wrap; align-items:center; justify-content:space-between; padding:7px 0; border-bottom:1px solid var(--line); }
.capture-method code { font-size:12px; overflow-wrap:anywhere; }
.capture-method small { color:var(--muted); font-size:11px; }
.capture-savebar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; margin-top:14px; padding:12px 0; border-top:1px solid var(--line); }
.save-actions { display:flex; gap:8px; }
.settings-error,.settings-conflict { font-size:12px; margin:10px 0; padding:10px; border-left:3px solid var(--accent); background:var(--surface); }
.settings-conflict>.n-button { margin-left:8px; }
.changes-list { font-size:12px; margin:0 0 12px; padding-left:20px; }
.process-feedback { font-size:12px; margin-top:10px; }
.process-feedback>div { margin:6px 0; }
@media(max-width:700px) { .capture-grid { grid-template-columns:1fr; } .capture-groups { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); } }
@media(max-width:400px) { .capture-groups,.capture-leaves { grid-template-columns:1fr; } }
</style>
