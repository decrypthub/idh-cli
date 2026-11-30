<script setup lang="ts">
import { computed, ref, watch, nextTick, onBeforeUnmount } from 'vue';
import { ChevronDownOutline, RefreshOutline, PhonePortraitOutline, AddOutline, CreateOutline, CheckmarkOutline } from '@vicons/ionicons5';
import type { InputInst } from 'naive-ui';
import { store, refreshDevices, addDeviceByAddress, addUsbDeviceById, removeDeviceById, reconnectDeviceById, renameDeviceById, toast, type DeviceView } from '../store';

const props = defineProps<{ devices: DeviceView[]; failed: boolean; selected: string }>();
const emit = defineEmits<{ select: [key: string]; visibility: [open: boolean] }>();
const show = ref(false), adding = ref(false), addMode = ref<'lan' | 'usb'>('lan');
const address = ref(''), busy = ref(''), error = ref('');
const renaming = ref(false), renameText = ref(''), renameId = ref('');
const renameBlocked = ref(false);
const renameInput = ref<InputInst | null>(null);
const pendingRemove = ref<DeviceView | null>(null);
const current = computed(() => props.devices.find(d => d.key === props.selected));
const sortedDevices = computed(() => [...props.devices].sort((a,b) => Number(b.online === true) - Number(a.online === true) || a.label.localeCompare(b.label)));
const usb = computed(() => store.usb);
const disabled = computed(() => !!busy.value || store.deviceSelecting);
let epoch = 0, operation = 0, disposed = false;
const statusLabel = (d: DeviceView) => props.failed ? '状态未刷新' : d.online === true ? '已连接' : d.online === false ? '未连接' : '状态未确认';
const dotClass = (d: DeviceView) => props.failed ? '' : d.online === true ? 'ok' : d.online === false ? 'bad' : '';
const ERRORS: Record<string,string> = {
  invalid_address:'地址无效，请输入手机 Manager 展示的 IP:端口', not_a_device:'该地址不是 IDH 设备服务',
  device_unavailable:'设备暂时不可达，请检查手机局域网开关或 USB 连接', unknown_device:'连接记录已变化，请刷新',
  no_saved:'本次未加载已保存连接，不能修改连接记录', invalid_connection_label:'名称最多 64 个字符，不能包含控制字符',
  connection_save_failed:'连接名称保存失败，请刷新核对', unreachable:'设备仍无法连接',
  connection_rename_unconfirmed:'命名结果未确认，请刷新核对；未自动重试写入',
};
function describeError(e: unknown) { const code=e instanceof Error ? e.message : String(e); return ERRORS[code] || `操作失败：${code}`; }
function openDialog() { show.value = true; error.value = ''; }
watch(show, open => { epoch++; emit('visibility',open); if (!open) { adding.value=false; renaming.value=false; pendingRemove.value=null; } });
watch(() => props.selected, () => { epoch++; error.value=''; renaming.value=false; renameId.value=''; pendingRemove.value=null; });
onBeforeUnmount(() => { disposed=true; epoch++; emit('visibility',false); });
async function action(label: string, run: () => Promise<unknown>, complete?: () => void) {
  if (disabled.value) return;
  const token=epoch, id=++operation; busy.value=label; error.value='';
  try { await run(); if (!disposed && token===epoch) complete?.(); }
  catch(e) { if (!disposed && token===epoch) { error.value=describeError(e); if(label==='rename' && e instanceof Error && e.message==='connection_rename_unconfirmed') renameBlocked.value=true; } }
  finally { if (id===operation) busy.value=''; }
}
function cancelAdd() { if(!disabled.value) { adding.value=false; error.value=''; } }
function pick(d: DeviceView) {
  if(disabled.value)return;
  adding.value=false;renaming.value=false;renameId.value='';renameBlocked.value=false;pendingRemove.value=null;error.value='';
  if(d.key!==props.selected)emit('select',d.key);
}
async function refresh() {
  await action('refresh',async()=>{await refreshDevices();if(store.devicesFailed)throw Error('设备列表读取失败，已有连接未移除');},()=>{
    if(renameBlocked.value) error.value='请核对当前连接名称；未确认前不会再次发送命名写入，可取消后重新命名';
  });
}
async function add() {
  const value=address.value.trim(); if(!value)return;
  await action('add',()=>addDeviceByAddress(value),()=>{address.value='';adding.value=false;toast('连接记录已添加，状态以设备列表为准');});
}
async function addUsb(id: string) { await action('usb',()=>addUsbDeviceById(id),()=>{adding.value=false;toast('USB 连接记录已添加');}); }
async function reconnect(d: DeviceView) {
  await action('reconnect',async()=>{const reply=await reconnectDeviceById(d.key);if(!reply.online)throw Error(reply.error||'device_unavailable');},()=>toast(`${d.label} 已连接`));
}
async function startRename() {
  const d=current.value;if(!d||disabled.value)return;
  renameId.value=d.key;renameText.value=d.connectionName||'';renaming.value=true;renameBlocked.value=false;error.value='';
  await nextTick();renameInput.value?.focus();
}
async function saveRename() {
  const d=current.value;if(!d||d.key!==renameId.value||renameBlocked.value)return;
  const value=renameText.value;
  await action('rename',()=>renameDeviceById(d.key,value),()=>{renaming.value=false;toast('连接名称已保存到此电脑');});
}
function prepareRemove(open: boolean) { pendingRemove.value=open&&!disabled.value&&current.value?{...current.value}:null; }
async function confirmRemove() {
  const d=pendingRemove.value;pendingRemove.value=null;
  if(!d||d.key!==props.selected){error.value='设备选择已变化，请重新确认要移除的连接';return false;}
  await action('remove',()=>removeDeviceById(d.key),()=>toast('电脑上的连接记录已移除，手机数据未删除'));
}
</script>

<template>
  <section class="device-picker">
    <button type="button" class="device-context" :aria-label="current ? `设备 ${current.label}` : '选择设备'" aria-haspopup="dialog" :aria-expanded="show" title="设备（打开设备窗口）" @click="openDialog">
      <span class="context-label">设备</span><strong class="device-trigger-name" :title="current?.label">{{ current?.label || (failed ? '设备读取失败' : '选择设备') }}</strong>
      <span class="device-link">{{ current ? statusLabel(current) : '' }}</span><span class="menu-chevron"><n-icon size="11" :component="ChevronDownOutline" /></span>
    </button>
    <n-modal v-model:show="show" preset="card" class="device-modal ui-window" aria-label="设备管理" :style="{width:'min(680px, calc(100vw - 24px))',height:'min(560px, calc(100dvh - 48px))'}" :content-style="{padding:'0',display:'flex',minHeight:'0',overflow:'hidden'}" :segmented="{content:true}">
      <template #header><span>设备 <small class="device-muted">{{ devices.length || '' }}</small></span></template>
      <template #header-extra><n-button size="small" quaternary circle aria-label="刷新设备" title="刷新设备" :loading="busy==='refresh'" :disabled="disabled" @click="refresh"><template #icon><n-icon :component="RefreshOutline" /></template></n-button></template>
      <div class="device-dialog-layout">
        <aside class="device-dialog-nav">
          <div class="dev-list ui-nav" aria-label="设备连接列表">
            <div v-for="d in sortedDevices" :key="d.key" class="dev-item" :class="{active:d.key===selected}">
              <button type="button" class="dev-pick ui-nav-item" :aria-label="`选择设备 ${d.label}`" :aria-pressed="d.key===selected" :disabled="disabled" @click="pick(d)">
                <span class="status-dot" :class="dotClass(d)"></span><span class="dev-item-copy"><strong :title="d.label">{{d.label}}</strong><small>{{statusLabel(d)}}</small></span><n-icon v-if="d.key===selected" :component="CheckmarkOutline" size="15" aria-label="当前使用" />
              </button>
            </div>
            <p v-if="!devices.length" class="device-empty">{{store.devicesLoading?'正在读取设备…':failed?'设备列表读取失败':'尚未添加设备'}}</p>
          </div>
          <footer class="dev-foot"><n-button size="small" quaternary :disabled="disabled" @click="adding=!adding;error=''" :aria-expanded="adding"><template #icon><n-icon :component="AddOutline" /></template>添加设备</n-button></footer>
        </aside>
        <div class="device-dialog-main">
          <section v-if="adding" class="device-add-panel" aria-label="添加设备">
            <h3>添加设备</h3><n-radio-group v-model:value="addMode" size="small" :disabled="disabled" aria-label="连接方式"><n-radio-button value="lan">局域网</n-radio-button><n-radio-button value="usb">USB</n-radio-button></n-radio-group>
            <template v-if="addMode==='lan'"><label class="device-field-label">设备连接地址<n-input v-model:value="address" placeholder="192.168.1.20:8088" :input-props="{'aria-label':'设备连接地址'}" :disabled="disabled" @keyup.enter="add" /></label><p class="device-note">在手机 Manager 的“连接”页开启局域网连接，复制该页地址。</p><div class="device-actions"><n-button size="small" type="primary" :disabled="disabled||!address.trim()" :loading="busy==='add'" @click="add">连接</n-button></div></template>
            <template v-else><p class="device-note">用数据线连接手机并信任此电脑，再刷新检测。</p><n-button size="small" :disabled="disabled" :loading="busy==='refresh'" @click="refresh">检测 USB 设备</n-button><div v-for="id in usb" :key="id" class="device-usb-row"><code>{{id}}</code><n-button size="small" :disabled="disabled" @click="addUsb(id)">连接</n-button></div><p v-if="!usb.length" class="device-note">{{store.devicesLoading?'正在检测…':store.devicesFailed?'USB 列表读取失败，请刷新重试':'尚未检测到 USB 设备'}}</p></template>
            <div class="device-actions device-add-cancel"><n-button size="small" quaternary :disabled="disabled" @click="cancelAdd">取消</n-button></div>
          </section>
          <section v-else-if="current" class="dev-summary">
            <div class="dev-summary-row"><span class="device-face"><n-icon size="23" :component="PhonePortraitOutline" /></span><div class="dev-summary-id"><strong :title="current.label">{{current.label}}</strong><small>{{store.deviceSelecting?'正在切换…':statusLabel(current)}}</small></div><n-button size="small" quaternary circle aria-label="命名连接" title="命名连接" :disabled="disabled" @click="startRename"><template #icon><n-icon :component="CreateOutline" /></template></n-button></div>
            <div v-if="renaming" class="connection-editor"><label class="device-field-label">连接名称 · 仅此电脑<n-input ref="renameInput" v-model:value="renameText" :maxlength="64" placeholder="留空恢复默认名称" :input-props="{'aria-label':'连接名称'}" :disabled="disabled" @keyup.enter="saveRename" @keyup.esc="renaming=false" /></label><div class="device-actions"><n-button size="small" type="primary" :disabled="disabled||renameBlocked" :loading="busy==='rename'" @click="saveRename">{{busy==='rename'?'保存 / 核验中…':'保存名称'}}</n-button><n-button size="small" quaternary :disabled="disabled" @click="renaming=false">取消</n-button></div></div>
            <dl class="device-facts"><dt>连接地址</dt><dd>{{current.address}}</dd><dt>连接方式</dt><dd>{{current.identitySource==='usb'?'USB':'局域网 / 网络地址'}}</dd><dt>身份来源</dt><dd>{{current.identityHint||'当前连接地址'}}</dd></dl>
            <div class="device-actions"><n-button size="small" :disabled="disabled" :loading="busy==='reconnect'" @click="reconnect(current)">重连</n-button><n-popconfirm @update:show="prepareRemove" @positive-click="confirmRemove" positive-text="移除连接" negative-text="取消"><template #trigger><n-button size="small" quaternary :disabled="disabled">移除连接</n-button></template>仅移除此电脑上的连接记录，不删除手机数据或结束应用。</n-popconfirm></div>
          </section>
          <p v-else class="device-empty">{{failed?'暂时无法读取设备，请刷新重试。':'从左侧选择设备，或添加局域网 / USB 连接。'}}</p>
          <p v-if="failed" class="device-error" role="alert">设备列表读取失败，已有连接保留，不自动切换目标。</p><p v-if="error" class="device-error" role="alert">{{error}}</p>
        </div>
      </div>
    </n-modal>
  </section>
</template>

<style scoped>
.device-trigger-name{max-width:min(210px,25vw);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.device-dialog-layout{display:grid;grid-template-columns:220px minmax(0,1fr);width:100%;height:100%;min-height:0}.device-dialog-nav{display:flex;flex-direction:column;min-width:0;min-height:0;border-right:1px solid var(--line);background:var(--surface-2)}.dev-list{flex:1;overflow:auto;padding:8px}.dev-item{border-radius:6px;margin-bottom:3px}.dev-pick{display:flex;align-items:center;gap:9px;width:100%;padding:11px 10px;border:0;border-radius:6px;background:transparent;color:var(--ink);text-align:left;font:inherit;cursor:pointer}.dev-item.active .dev-pick,.dev-pick:hover{background:var(--surface)}.dev-pick:focus-visible{outline:2px solid var(--blue);outline-offset:-2px}.dev-pick:disabled{cursor:wait;opacity:.65}.dev-item-copy{display:grid;gap:4px;min-width:0;flex:1}.dev-item-copy strong{font-size:12px;font-weight:550;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.dev-item-copy small,.device-muted,.device-note,.dev-summary-id small{color:var(--muted);font-size:12px}.dev-foot{padding:10px;border-top:1px solid var(--line)}.device-dialog-main{padding:20px;min-width:0;overflow:auto}.dev-summary-row{display:flex;gap:12px;align-items:center;margin-bottom:20px}.device-face{display:grid;place-items:center;width:42px;height:48px;border-radius:8px;background:var(--surface-2);flex:none}.dev-summary-id{display:grid;gap:5px;min-width:0;flex:1}.dev-summary-id strong{font-size:15px;overflow-wrap:anywhere}.device-facts{display:grid;grid-template-columns:66px minmax(0,1fr);gap:13px 12px;margin:0 0 24px;font-size:12px}.device-facts dt{color:var(--muted)}.device-facts dd{margin:0;overflow-wrap:anywhere}.device-actions{display:flex;flex-wrap:wrap;gap:9px}.device-empty,.device-note{line-height:1.7;font-size:12px;color:var(--muted)}.device-error{font-size:12px;line-height:1.6;color:var(--red);overflow-wrap:anywhere}.device-field-label{display:grid;gap:8px;margin:16px 0;font-size:12px}.device-add-panel h3{font-size:15px;margin:0 0 16px}.connection-editor{margin-bottom:20px}.device-usb-row{display:flex;gap:8px;align-items:center;margin:12px 0}.device-usb-row code{min-width:0;flex:1;overflow-wrap:anywhere;font-size:11px}@media(max-width:560px){.device-dialog-layout{grid-template-columns:140px minmax(0,1fr)}.device-dialog-main{padding:14px}.device-facts{grid-template-columns:1fr;gap:6px}.device-facts dd{margin-bottom:8px}.dev-pick{padding:10px 7px}.dev-summary-row{gap:7px}.device-face{display:none}}
</style>
