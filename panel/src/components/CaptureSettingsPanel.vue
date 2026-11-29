<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { store, toast } from '../store';
import { settingsChangeLabel } from '../settingsPresentation';
import { BOARD_GROUPS, BOARD_LABEL, type CaptureBoard } from '../boardCapture';
const props=withDefaults(defineProps<{board?:CaptureBoard;mode?:'all'|'capture'|'advanced'}>(),{mode:'all'});
import { ApiError, getAppSettings, saveAppSettings, generateDeviceProfile, type AppSettings, type AppSettingsSnapshot } from '../api';
import { copySettings, settingsChanges, mergeDraft, settingsScope, rememberSettingsDraft, readSettingsDraft, validateSettings, planSettingsImport, settingsSections, type SettingsSection } from '../captureSettings';
const snapshot = ref<AppSettingsSnapshot | null>(null), draft = ref<AppSettings | null>(null), base = ref<AppSettings | null>(null);
const revision = ref('0'), processGenerations = ref<string[]>([]), loading = ref(false), saving = ref(false), error = ref(''), readError = ref('');
const generatingProfile = ref(false);
const query = ref(''), selectedGroup = ref(store.settingsFocusGroup || 'DIGEST'), selectedLeaf = ref('MD5'), showChanges = ref(false);
watch(() => store.settingsFocusGroup, groupId => { if (groupId) { selectedGroup.value = groupId; selectedLeaf.value = ''; query.value = ''; } });
const tab = ref<SettingsSection | 'transfer'>('capture');
const allTabs: Array<{ id: SettingsSection | 'transfer'; title: string }> = [{ id: 'capture', title: 'Hook 采集' }, { id: 'noise', title: '噪声规则' }, { id: 'spoof', title: '伪装与绕过' }, { id: 'logging', title: '日志保留' }, { id: 'transfer', title: '导入与导出' }];
const tabs=computed(()=>allTabs.filter(item=>props.mode!=='advanced'||item.id!=='capture'));
watch(()=>props.mode,mode=>{if(mode==='capture')tab.value='capture';else if(mode==='advanced'&&tab.value==='capture')tab.value='noise';},{immediate:true});
watch(()=>props.board,()=>{query.value='';selectedLeaf.value='';if(props.board)selectedGroup.value=BOARD_GROUPS[props.board][0]||'';});
const sectionNames: Record<SettingsSection, string> = { capture: 'Hook 采集', noise: '噪声规则', spoof: '伪装与绕过', logging: '日志保留' };
const scope = computed(() => settingsScope(store.selectedDeviceKey, store.chosenPkg));
const changes = computed(() => settingsChanges(base.value, draft.value)), dirty = computed(() => changes.value.length > 0);
const conflicted = computed(() => !!snapshot.value && dirty.value && (snapshot.value.revision !== revision.value || JSON.stringify(snapshot.value.processGenerations) !== JSON.stringify(processGenerations.value)));
const groups = computed(() => (snapshot.value?.catalogue ?? []).filter(g=>!props.board||BOARD_GROUPS[props.board].includes(g.id)).filter(g => !query.value.trim() || `${g.title} ${g.id} ${g.methods.join(' ')}`.toLowerCase().includes(query.value.trim().toLowerCase())));
const group = computed(() => groups.value.find(g => g.id === selectedGroup.value) ?? groups.value[0]);
const leaves = computed(() => {
  const q = query.value.trim().toLowerCase(), g = group.value;
  return !g ? [] : g.leaves.filter(l => !q || `${g.id} ${g.title}`.toLowerCase().includes(q) || `${l.id} ${l.title} ${l.methods.join(' ')}`.toLowerCase().includes(q));
});
const leaf = computed(() => leaves.value.find(l => l.id === selectedLeaf.value) ?? leaves.value[0]);
const methods = computed(() => leaf.value?.methods ?? group.value?.methods ?? []);
const status = computed(() => loading.value && !snapshot.value ? '读取中…' : snapshot.value ? ({ offline: '配置已保存 · 当前无在线引擎', pending: '配置已保存 · 等待引擎确认', applied: '在线引擎已确认' })[snapshot.value.status] : '');
const importError = ref('');
const selectedSections = ref<SettingsSection[]>([...settingsSections]), importDocument = ref<unknown>(null), importName = ref('');
const importPlan = computed(() => {
  if (!base.value || !draft.value || !snapshot.value || !importDocument.value || !selectedSections.value.length) return null;
  try { return planSettingsImport(base.value, draft.value, importDocument.value, selectedSections.value, snapshot.value.catalogue, snapshot.value.maxDocumentBytes); }
  catch { return null; }
});
const deviceFields = [{ id: 'hw_machine', title: '硬件型号' }, { id: 'hw_model', title: '内部机型' }, { id: 'os_version', title: '系统版本' }, { id: 'device_name', title: '设备名称' }, { id: 'idfv', title: 'IDFV' }, { id: 'idfa', title: 'IDFA' }] as const;
let generation = 0, reading = false, timer: ReturnType<typeof setInterval> | undefined, controller: AbortController | null = null;
function message(e: unknown): string {
  const code = e instanceof Error ? e.message : String(e);
  return ({ app_settings_too_large: '配置请求过大，请缩减规则后重试。', contract_mismatch: '设备与电脑版本不匹配，请成套更新。', device_changed: '设备选择已变化，草稿未丢失。', device_unavailable: '设备不可达，草稿已保留。', revision_conflict: '其它客户端已修改配置，请先合并或读取最新配置。', stale_generation: '应用进程已变化，请重新读取并确认后再保存。', app_settings_storage_error: '设备未能保存配置，请检查存储后重试。', invalid_app_settings: '配置字段、类型或大小不符合要求，未保存。', '404 Not Found': '设备与电脑版本不匹配，请使用同一套安装包。' } as Record<string, string>)[code] ?? `操作失败：${code}`;
}
function remember() {
  rememberSettingsDraft(scope.value, dirty.value && draft.value && base.value ? { revision: revision.value, base: base.value, settings: draft.value, processGenerations: processGenerations.value } : null);
}
async function refresh(initial = false) {
  const bundle = store.chosenPkg, device = store.selectedDeviceKey, token = generation;
  if (!bundle || !device || reading) return;
  reading = true; if (initial) loading.value = true; const request = new AbortController(); controller = request;
  try {
    const value = await getAppSettings(bundle, device, request.signal);
    if (token !== generation) return;
    validateSettings(value.settings, value.catalogue, value.maxDocumentBytes);
    snapshot.value = value;
    if (!dirty.value && !saving.value) {
      draft.value = copySettings(value.settings); base.value = copySettings(value.settings); revision.value = value.revision; processGenerations.value = [...value.processGenerations];
    }
    readError.value = '';
  } catch (e) { if (token === generation && !request.signal.aborted) readError.value = message(e); }
  finally { if (token === generation) { reading = false; loading.value = false; controller = null; } }
}
function toggleGroup(id: string, value: boolean) { if (draft.value && !saving.value) { draft.value.capture.groups[id].enabled = value; remember(); } }
function toggleLeaf(id: string, value: boolean) { if (draft.value && group.value && !saving.value) { draft.value.capture.groups[group.value.id].leaves[id] = value; remember(); } }
function lines(text: string) { return text.split(/\r?\n/).filter(s => s.length > 0); }
function setPatterns(board: 'crypto' | 'sys', value: string) { if (draft.value) { draft.value.noise[board].patterns = lines(value); remember(); } }
function setSpoofList(key: 'paths' | 'schemes' | 'images', value: string) { if (draft.value) { draft.value.spoof.jb[key] = lines(value); remember(); } }
function discard() {
  if (!snapshot.value) return;
  draft.value = copySettings(snapshot.value.settings); base.value = copySettings(snapshot.value.settings); revision.value = snapshot.value.revision; processGenerations.value = [...snapshot.value.processGenerations];
  error.value = ''; showChanges.value = false; remember();
}
function rebase() {
  if (!base.value || !draft.value || !snapshot.value) return;
  const merged = mergeDraft(base.value, draft.value, snapshot.value.settings);
  try { validateSettings(merged, snapshot.value.catalogue, snapshot.value.maxDocumentBytes); }
  catch (e) { error.value = message(e); return; }
  draft.value = merged; base.value = copySettings(snapshot.value.settings); revision.value = snapshot.value.revision; processGenerations.value = [...snapshot.value.processGenerations];
  error.value = '已合并你的更改。请检查变更，再保存到当前进程。'; remember();
}
async function save() {
  if (!draft.value || !snapshot.value || !dirty.value || saving.value || conflicted.value) return;
  const bundle = store.chosenPkg, device = store.selectedDeviceKey, key = scope.value, token = generation;
  let settings: AppSettings;
  try { settings = validateSettings(draft.value, snapshot.value.catalogue, snapshot.value.maxDocumentBytes); }
  catch (e) { error.value = message(e); return; }
  saving.value = true; error.value = '';
  try {
    const result = await saveAppSettings(bundle, device, revision.value, settings, [...processGenerations.value]);
    rememberSettingsDraft(key, null); if (token !== generation) return;
    snapshot.value = result; base.value = copySettings(result.settings); draft.value = copySettings(result.settings); revision.value = result.revision; processGenerations.value = [...result.processGenerations]; showChanges.value = false;
    toast(result.status === 'applied' ? '配置已保存并确认' : result.status === 'offline' ? '配置已保存，等待引擎上线后确认' : '配置已保存，等待引擎确认');
  } catch (e) {
    if (token !== generation) return;
    if (e instanceof ApiError && e.status === 409 && (e.payload as AppSettingsSnapshot)?.error === 'revision_conflict') snapshot.value = e.payload as AppSettingsSnapshot;
    error.value = message(e); remember(); void refresh();
  } finally { if (token === generation) saving.value = false; }
}
async function randomProfile() {
  if (!draft.value || !snapshot.value || saving.value || generatingProfile.value) return;
  const token = generation; generatingProfile.value = true; error.value = '';
  try {
    const result = await generateDeviceProfile(store.selectedDeviceKey);
    if (token !== generation || !draft.value || !snapshot.value) return;
    const next = copySettings(draft.value);
    for (const field of deviceFields) next.spoof.device[field.id] = result.profile[field.id];
    draft.value = validateSettings(next, snapshot.value.catalogue, snapshot.value.maxDocumentBytes);
    remember(); toast(`${result.label} 已载入草稿，未自动启用或保存`);
  } catch (e) { if (token === generation) error.value = message(e); }
  finally { if (token === generation) generatingProfile.value = false; }
}
function bindingState(method: string) {
  const reports = snapshot.value?.processes ?? [];
  if (!reports.length || reports.some(p => p.bindings[method] === undefined)) return '尚无原入口回执';
  return reports.every(p => p.bindings[method]) ? '原函数已就绪' : reports.every(p => !p.bindings[method]) ? '原函数未就绪' : '部分进程未就绪';
}
function groupState(id: string) {
  const g = draft.value?.capture.groups[id]; if (!g?.enabled) return '本组已关闭';
  const values = Object.values(g.leaves), on = values.filter(Boolean).length;
  return `${on}/${values.length} 项采集`;
}
function changeText(value: unknown) { return typeof value === 'boolean' ? value ? '开' : '关' : Array.isArray(value) ? `${value.length} 条` : typeof value === 'number' ? String(value) : '已修改'; }
function exportSaved() {
  if (!snapshot.value) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot.value.settings)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = `${store.chosenPkg}-idh-settings-v2.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function loadImport(event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0], token = generation; input.value = '';
  if (!file || !snapshot.value) return;
  importError.value = ''; error.value = '';
  try {
    if (file.size > 128 * 1024) throw new Error('文件超过128KiB，请检查是否选择了配置 JSON。');
    let value: unknown; try { value = JSON.parse(await file.text()); } catch { throw new Error('所选配置文件不是有效的JSON，请检查内容后重新选择。'); } if (token !== generation) return;
    validateSettings(value, snapshot.value.catalogue, snapshot.value.maxDocumentBytes); importDocument.value = value; importName.value = file.name; error.value = '';
  } catch (e) { if (token === generation) { importDocument.value = null; importName.value = ''; importError.value = message(e); } }
}
function cancelImport() {
  importDocument.value = null; importName.value = ''; importError.value = '';
  toast('已取消导入，当前草稿保留');
}
function applyImport() {
  const plan = importPlan.value;
  if (!plan || !plan.changes.length) return;
  try {
    if (plan.overwritten.length && !window.confirm(`将导入${plan.sections.map(s => sectionNames[s]).join('、')}，覆盖 ${plan.overwritten.length} 项未保存修改；保留 ${plan.retainedDraftCount} 项其他草稿。继续载入？此操作不会保存到设备。`)) return;
    draft.value = copySettings(plan.settings); error.value = ''; showChanges.value = true; importError.value = ''; remember();
    toast('已载入草稿，检查后保存才会生效');
  } catch (e) { importError.value = message(e); }
}
watch(scope, (key, previous) => {
  if (previous && dirty.value && draft.value && base.value) rememberSettingsDraft(previous, { revision: revision.value, base: base.value, settings: draft.value, processGenerations: processGenerations.value });
  generation++; controller?.abort(); reading = false; saving.value = false; snapshot.value = null; error.value = ''; readError.value = ''; generatingProfile.value = false; importError.value = ''; importDocument.value = null; importName.value = '';
  const cached = readSettingsDraft(key); draft.value = cached?.settings ?? null; base.value = cached?.base ?? null; revision.value = cached?.revision ?? '0'; processGenerations.value = cached?.processGenerations ?? [];
  void refresh(true);
}, { immediate: true });
onMounted(() => { timer = setInterval(() => { if (document.visibilityState !== 'hidden') void refresh(); }, 2000); });
onBeforeUnmount(() => { remember(); generation++; controller?.abort(); if (timer) clearInterval(timer); });
</script>
<template>
  <section class="capture-settings" aria-label="当前应用设置">
    <div class="capture-heading"><h3>{{ props.mode==='advanced'?'应用高级配置':props.board?BOARD_LABEL[props.board]:'应用设置' }}</h3><n-button size="small" tertiary :loading="loading" @click="refresh(true)">重新读取</n-button></div>
    <p v-if="!store.chosenPkg" class="set-status">先选择要配置的应用。</p>
    <div v-if="error || readError" class="settings-error" role="alert">{{ error || readError }}</div>
    <div v-if="conflicted" class="settings-conflict" role="alert">配置或运行进程已变化，未覆盖草稿。<n-button size="small" @click="rebase">合并并确认当前进程</n-button><n-button size="small" text @click="discard">读取最新配置</n-button></div>
    <template v-if="snapshot && draft">

      <ul v-if="dirty && showChanges" class="changes-list"><li v-for="change in changes" :key="change.path.join('.')">{{ settingsChangeLabel(change.path, snapshot.catalogue) }}：{{ changeText(change.before) }} → {{ changeText(change.after) }}</li></ul>
      <nav v-if="props.mode!=='capture'" class="settings-tabs" aria-label="高级设置板块"><button v-for="item in tabs" :key="item.id" type="button" :aria-current="tab === item.id ? 'page' : undefined" @click="tab = item.id">{{ item.title }}</button></nav>
      <template v-if="tab === 'capture'">
        <details class="capture-help"><summary>采集说明</summary><p>开关控制事件采集，不代表从进程卸载 Hook。关闭父项会保留子项选择；入口就绪回执不代表每个调用路径都已覆盖。</p></details>
        <n-input v-model:value="query" size="small" clearable placeholder="搜索功能或绑定方法" :input-props="{ 'aria-label': '搜索 Hook 或方法' }" />
        <div class="mobile-group-picker" v-if="group">
          <label>功能<select :value="group.id" aria-label="选择 Hook 功能" @change="selectedGroup = ($event.target as HTMLSelectElement).value; selectedLeaf = ''"><option v-for="item in groups" :key="item.id" :value="item.id">{{ item.title }}</option></select></label>
          <n-switch size="small" :aria-label="`启用${group.title}采集`" :value="draft.capture.groups[group.id].enabled" :disabled="saving" @update:value="v => toggleGroup(group!.id, !!v)" />
        </div><p v-else class="mobile-group-empty set-status">没有匹配的功能或方法。</p>
        <div class="capture-grid">
          <div class="capture-groups" aria-label="捕获功能"><div v-for="item in groups" :key="item.id" class="capture-group" :class="{ selected: item.id === group?.id }">
            <button type="button" :aria-pressed="item.id === group?.id" @click="selectedGroup = item.id; selectedLeaf = item.leaves[0]?.id ?? ''"><span>{{ item.title }}</span><small>{{ groupState(item.id) }}</small></button>
            <n-switch size="small" :aria-label="`启用${item.title}采集`" :value="draft.capture.groups[item.id].enabled" :disabled="saving" @update:value="v => toggleGroup(item.id, !!v)" />
          </div><div v-if="!groups.length" class="set-status">没有匹配的功能或方法。</div></div>
          <div v-if="group" class="capture-detail"><h4>{{ group.title }} <small>{{ groupState(group.id) }}</small></h4>
            <div class="capture-leaves" aria-label="第二层级开关"><div v-for="item in leaves" :key="item.id" class="capture-leaf" :class="{ selected: item.id === leaf?.id }">
              <button type="button" :aria-pressed="item.id === leaf?.id" @click="selectedLeaf = item.id">{{ item.title }}</button>
              <n-switch size="small" :aria-label="`捕获 ${item.title}`" :value="draft.capture.groups[group.id].leaves[item.id]" :disabled="saving || !draft.capture.groups[group.id].enabled" @update:value="v => toggleLeaf(item.id, !!v)" />
            </div></div>
            <div class="methods-title">{{ leaf?.title ?? group.title }} · 绑定方法</div>
            <div v-for="method in methods" :key="method" class="capture-method"><code>{{ method }}</code><small>{{ bindingState(method) }}</small></div>
            <p v-if="group.dependencies?.length" class="set-status">生命周期依赖：{{ group.dependencies.join('、') }}。保持内部跟踪，不强制记录事件。</p>
          </div>
        </div>
      </template>
      <div v-else-if="tab === 'noise'" class="settings-form">
        <section v-for="board in (['crypto', 'sys'] as const)" :key="board"><label class="toggle-line"><span>{{ board === 'crypto' ? '加解密噪声过滤' : '系统噪声过滤' }}</span><n-switch v-model:value="draft.noise[board].enabled" :disabled="saving" @update:value="remember" /></label>
          <label class="field">匹配规则，每行一条<textarea :value="draft.noise[board].patterns.join('\n')" rows="5" :disabled="saving" @input="setPatterns(board, ($event.target as HTMLTextAreaElement).value)" /></label>
        </section><p class="set-status">不区分大小写的完整文本匹配；命中事件进入噪声板块，不会直接删除。</p>
      </div>
      <div v-else-if="tab === 'spoof'" class="settings-form">
        <label class="toggle-line">越狱痕迹隐藏<n-switch v-model:value="draft.spoof.jb.on" :disabled="saving" @update:value="remember" /></label>
        <label class="toggle-line">反调试绕过<n-switch v-model:value="draft.spoof.anti_debug.on" :disabled="saving" @update:value="remember" /></label>
        <details><summary>隐藏规则</summary><label v-for="item in ([{ key: 'paths', title: '路径' }, { key: 'schemes', title: 'URL Scheme' }, { key: 'images', title: '镜像关键词' }] as const)" :key="item.key" class="field">{{ item.title }}，每行一条<textarea :value="draft.spoof.jb[item.key].join('\n')" rows="5" :disabled="saving" @input="setSpoofList(item.key, ($event.target as HTMLTextAreaElement).value)" /></label></details>
        <label class="toggle-line">设备信息伪装<n-switch v-model:value="draft.spoof.device.on" :disabled="saving" @update:value="remember" /></label>
        <p class="set-status">会改变目标应用读取到的信息。仅在此应用内生效，空字段不替换原值。</p>
        <n-button size="small" :loading="generatingProfile" :disabled="saving" @click="randomProfile">生成随机配置到草稿</n-button><p class="set-status">仅替换下方六个字段，不自动开启或保存。</p>
        <div class="device-fields"><label v-for="field in deviceFields" :key="field.id" class="field">{{ field.title }}<input v-model="draft.spoof.device[field.id]" :disabled="saving" autocomplete="off" @input="remember" /></label></div>
      </div>
      <div v-else-if="tab === 'logging'" class="settings-form">
        <label class="field">每类内存事件保留条数<input v-model.number="draft.logging.maxEntries" type="number" min="1" max="20000" :disabled="saving" @input="remember" /></label>
        <label class="field">单个日志文件上限（字节）<input v-model.number="draft.logging.maxFileBytes" type="number" min="0" max="2147483648" :disabled="saving" @input="remember" /></label>
        <p class="set-status">达到上限后滚动，另保留3个备份。0表示不限制文件大小，可能持续占用存储；建议保留默认上限。</p>
      </div>
      <div v-else class="settings-form">
        <p v-if="importError" class="settings-error" role="alert">{{ importError }}</p>
        <n-button size="small" @click="exportSaved">导出已保存配置</n-button><p class="set-status">导出完整当前版本 JSON，不包含未保存草稿。伪装字段可能包含标识符，请妥善保管。</p>
        <label class="field">选择当前版本配置文件<input type="file" accept="application/json,.json" :disabled="saving" @change="loadImport" /></label>
        <template v-if="importDocument"><p>{{ importName }}</p><fieldset><legend>导入到当前草稿的板块</legend><label v-for="section in settingsSections" :key="section" class="import-option"><input v-model="selectedSections" type="checkbox" :value="section" />{{ sectionNames[section] }}</label></fieldset><div v-if="importPlan" class="import-preview" role="status"><p>将导入：{{ selectedSections.map(section => sectionNames[section]).join('、') }}。</p><p>替换当前草稿 {{ importPlan.changes.length }} 项；覆盖已有未保存修改 {{ importPlan.overwritten.length }} 项；保留其他草稿 {{ importPlan.retainedDraftCount }} 项。</p><details v-if="importPlan.changes.length"><summary>查看导入前后差异</summary><ul><li v-for="change in importPlan.changes" :key="change.path.join('.')">{{ settingsChangeLabel(change.path, snapshot.catalogue) }}：{{ changeText(change.before) }} → {{ changeText(change.after) }}</li></ul></details></div><n-button size="small" :disabled="saving || !importPlan?.changes.length" @click="applyImport">{{ importPlan?.overwritten.length ? '确认覆盖所选草稿' : '载入草稿并检查' }}</n-button><n-button size="small" :disabled="saving" @click="cancelImport">取消导入，保留草稿</n-button></template>
      </div>
      <div class="capture-savebar"><n-button v-if="dirty" text size="small" @click="showChanges = !showChanges">草稿未应用 · {{ changes.length }} 项</n-button><span v-else class="set-status">{{ status }}</span><span class="save-actions"><n-button size="small" :disabled="saving || !dirty" @click="discard">放弃更改</n-button><n-button size="small" type="primary" :loading="saving" :disabled="conflicted || !dirty" @click="save">保存配置</n-button></span></div>
      <details v-if="snapshot.processes.length" class="process-feedback"><summary>进程确认 · {{ snapshot.processes.length }}</summary><div v-for="process in snapshot.processes" :key="process.processGeneration" class="set-status">PID {{ process.pid }} · {{ process.applied ? '完整配置已确认' : '等待完整配置确认' }}</div></details>
    </template>
  </section>
</template>

<style scoped>
.capture-settings { margin-bottom:24px; }
h3 { font-size:13px; margin:0; }
.capture-heading { display:flex; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:12px; }
.capture-heading>.n-button { margin-left:auto; }
.draft-status { font-size:12px; font-weight:600; color:var(--ink); }
.capture-detail h4 { font-size:13px; margin:0 0 12px; }
.capture-detail h4 small { font-weight:400; color:var(--muted); margin-left:8px; }
.mobile-group-picker,.mobile-group-empty { display:none; }
.mobile-group-picker label { display:flex; flex:1; align-items:center; gap:10px; min-width:0; font-size:12px; }
.mobile-group-picker select { flex:1; min-width:0; padding:9px; background:var(--bg); color:inherit; border:1px solid var(--line); border-radius:5px; font:inherit; }
.set-status { font-size:12px; color:var(--muted); }
.capture-grid { display:grid; grid-template-columns:minmax(180px,.75fr) minmax(0,1.6fr); gap:20px; margin-top:12px; }
.capture-group,.capture-leaf { display:flex; align-items:center; gap:8px; padding:5px 8px; border-bottom:1px solid var(--line); }
.capture-group.selected,.capture-leaf.selected { background:var(--surface); }
.capture-group button,.capture-leaf button { flex:1; min-width:0; border:0; background:transparent; color:inherit; padding:7px 0; text-align:left; font:inherit; }
.capture-group small { display:block; color:var(--muted); font-size:11px; }
.capture-leaves { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:0 12px; margin-bottom:18px; }
.capture-detail { min-width:0; align-self:start; }
.capture-groups { max-height:56dvh; overflow-y:auto; overscroll-behavior:contain; scrollbar-gutter:stable; }
.methods-title { font-size:12px; font-weight:600; padding:6px 0; }
.capture-method { display:flex; gap:12px; flex-wrap:wrap; align-items:center; justify-content:space-between; padding:7px 0; border-bottom:1px solid var(--line); }
.capture-method code { font-size:12px; overflow-wrap:anywhere; }
.capture-method small { color:var(--muted); font-size:11px; }
.capture-help{font-size:12px;color:var(--muted);margin:8px 0}.capture-help summary{cursor:pointer}.capture-help p{max-width:66ch;line-height:1.6}.capture-savebar { position:sticky; bottom:0; z-index:2; background:var(--bg); display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; margin-top:14px; padding:12px 0; border-top:1px solid var(--line); }
.save-actions { display:flex; gap:8px; }
.settings-error,.settings-conflict { font-size:12px; margin:10px 0; padding:10px; border-left:3px solid var(--accent); background:var(--surface); }
.settings-conflict>.n-button { margin-left:8px; }
.changes-list { font-size:12px; margin:0 0 12px; padding-left:20px; }
.process-feedback { font-size:12px; margin-top:10px; }
.process-feedback>div { margin:6px 0; }
@media(max-width:700px) { .capture-grid { grid-template-columns:1fr; } .capture-groups { display:none; } .mobile-group-picker { display:flex; gap:16px; align-items:center; margin-top:12px; } .mobile-group-empty { display:block; } }
@media(max-width:400px) { .capture-leaves { grid-template-columns:1fr; } }

.settings-tabs { display:flex; flex-wrap:wrap; gap:4px; margin:12px 0 18px; border-bottom:1px solid var(--line); }
.settings-tabs button { border:0; border-bottom:2px solid transparent; padding:9px 10px; background:none; color:var(--muted); font:inherit; font-size:12px; cursor:pointer; }
.settings-tabs button[aria-current] { color:var(--text); border-bottom-color:var(--accent); }
button:focus-visible,select:focus-visible,input:focus-visible,textarea:focus-visible,summary:focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
.settings-form { max-width:720px; }
.settings-form section { margin-bottom:22px; }
.toggle-line { display:flex; justify-content:space-between; align-items:center; gap:16px; padding:10px 0; font-size:13px; }
.field { display:flex; flex-direction:column; gap:7px; margin:12px 0; font-size:12px; }
.field input,.field textarea { box-sizing:border-box; min-width:0; width:100%; border:1px solid var(--line); border-radius:5px; background:var(--bg); color:inherit; padding:9px 10px; font:inherit; line-height:1.5; }
.field textarea { resize:vertical; font-family:ui-monospace,monospace; }
.device-fields { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:0 18px; }
.import-option { display:inline-flex; align-items:center; gap:5px; margin:6px 16px 6px 0; }
fieldset { border:1px solid var(--line); border-radius:5px; margin:12px 0; font-size:12px; }
summary { cursor:pointer; padding:6px 0; font-size:12px; }
@media(max-width:600px) { .device-fields { grid-template-columns:1fr; } }
.import-preview { border-left:2px solid var(--blue); padding:4px 12px; margin:12px 0; font-size:12px; }
.import-preview p { margin:6px 0; }
.import-preview ul { max-height:200px; overflow:auto; padding-left:18px; }
</style>
