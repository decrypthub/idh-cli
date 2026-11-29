<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';
import { ChevronDownOutline, RefreshOutline } from '@vicons/ionicons5';
import type { InputInst } from 'naive-ui';
import type { DeviceView } from '../store';
import { compactDeviceLabel } from '../settingsPresentation';
import {
  store, addDeviceByAddress, addUsbDeviceById, removeDeviceById, reconnectDeviceById, renameDeviceById, refreshDevices, toast,
} from '../store';

const props = defineProps<{ devices: DeviceView[]; failed: boolean; selected: string }>();
const emit = defineEmits<{ select: [key: string] }>();
const open = ref(false);
const address = ref('');
const busy = ref('');
const error = ref('');
const editingId = ref('');
const editName = ref('');
const nameInput = ref<InputInst | null>(null);
let nameTrigger: HTMLElement | undefined;
function setNameInput(el: unknown) { nameInput.value = el as InputInst | null; }
watch(open, value => { if (!value) editingId.value = ''; });
async function edit(d: DeviceView, event: MouseEvent) {
  nameTrigger = event.currentTarget as HTMLElement;
  error.value = ''; editingId.value = d.key; editName.value = d.connectionName || '';
  await nextTick(); nameInput.value?.focus();
}
async function cancelName() { editingId.value = ''; await nextTick(); nameTrigger?.focus(); }
async function saveName(d: DeviceView) {
  if (busy.value) return;
  error.value = ''; busy.value = d.key;
  try { await renameDeviceById(d.key, editName.value); editingId.value = ''; toast('已保存此电脑上的连接名称'); }
  catch (e) { error.value = describeError(e); }
  finally { busy.value = ''; if (!editingId.value) { await nextTick(); nameTrigger?.focus(); } }
}


const cur = computed(() => props.devices.find(d => d.key === props.selected));
const usb = computed(() => store.usb);
function pick(key: string) { emit('select', key); open.value = false; }

// 与 ADH 同一套分组与行结构：在线/离线分组 + 行内动作
const groups = computed(() => [
  { label: '在线', rows: props.devices.filter(d => d.online === true) },
  { label: '离线', rows: props.devices.filter(d => d.online !== true) },
].filter(g => g.rows.length));

function onDocClick(e: MouseEvent) {
  if (!(e.target as HTMLElement).closest('.device-picker')) open.value = false;
}
onMounted(() => document.addEventListener('click', onDocClick));
onUnmounted(() => document.removeEventListener('click', onDocClick));

// 服务端只回错误码，这里翻成用户能看懂的一句话；原始码留在 title 里便于排障
const ERRORS: Record<string, string> = {
  invalid_address: '地址无效，例如 192.168.1.20:8088',
  invalid_device_request: '请求格式不对',
  not_a_device: '这个地址不是设备（像是某个 App 的面板）',
  unknown_device: '列表里已经没有这台设备，请刷新',
  device_unavailable: '连不上该设备',
  no_saved: '面板以 --no-saved 启动，不能修改设备列表',
  unreachable: '连接不通',
  invalid_connection_label: '名称最多64个字符，不能包含换行或隐藏控制字符',
  connection_save_failed: '连接名称保存失败，原名称未更改',
};
function describeError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return ERRORS[raw] ?? `操作失败：${raw}`;
}

async function add() {
  error.value = '';
  busy.value = 'add';
  try {
    await addDeviceByAddress(address.value);
    toast(`已添加设备 ${address.value.trim()}`);
    address.value = '';
  } catch (e) {
    error.value = describeError(e);
  } finally {
    busy.value = '';
  }
}

async function refreshUsb() {
  if (busy.value) return;
  error.value = ''; busy.value = 'usb:refresh';
  try {
    await refreshDevices();
    if (store.devicesFailed) error.value = '设备列表读取失败，请刷新重试；也可运行 idh connect usb 诊断。';
  } catch (e) { error.value = describeError(e); }
  finally { busy.value = ''; }
}

async function addUsb(udid: string) {
  error.value = '';
  busy.value = `usb:${udid}`;
  try {
    await addUsbDeviceById(udid);
    toast('已添加 USB 设备');
  } catch (e) {
    error.value = describeError(e);
  } finally {
    busy.value = '';
  }
}

async function reconnect(d: DeviceView) {
  error.value = '';
  busy.value = d.key;
  try {
    const result = await reconnectDeviceById(d.key);
    toast(result.online
      ? `已重连 ${d.label}`
      : `${d.label} 仍无法连接（${ERRORS[result.error ?? ''] ?? result.error ?? 'unreachable'}）`);
  } catch (e) {
    error.value = describeError(e);
  } finally {
    busy.value = '';
  }
}

async function remove(d: DeviceView) {
  error.value = '';
  busy.value = d.key;
  try {
    await removeDeviceById(d.key);
    toast(`已删除 ${d.label}`);
  } catch (e) {
    error.value = describeError(e);
  } finally {
    busy.value = '';
  }
}
</script>

<template>
  <section class="device-picker" @keydown.esc.stop="open = false; ($event.currentTarget as HTMLElement).querySelector('button')?.focus()">
    <button type="button" class="device-context" :aria-label="cur ? `设备 ${cur.label}` : '选择设备'" :aria-expanded="open" :title="cur ? `${cur.label} · ${cur.address} · ${cur.identityHint}` : '切换设备'" @click.stop="open = !open">
      <span class="context-label">设备</span>
      <strong><span class="device-label-full">{{ cur?.label || (failed ? '设备读取失败' : '选择设备') }}</span><span class="device-label-compact">{{ cur ? compactDeviceLabel(cur) : (failed ? '设备读取失败' : '选择设备') }}</span></strong>
      <span class="device-link">{{ cur?.online === false ? '离线' : cur?.online ? '在线' : '' }}</span>
      <span class="menu-chevron"><n-icon size="11" :component="ChevronDownOutline" /></span>
    </button>
    <div class="popover device-menu" :class="{ show: open }">
      <div class="device-menu-label">设备</div>
      <template v-for="g in groups" :key="g.label">
        <div class="app-section">{{ g.label }}</div>
        <div v-for="d in g.rows" :key="d.key" class="device-entry">
        <div class="device-row">
          <button type="button" class="app-item" :class="{ active: d.key === selected }" :disabled="busy === d.key"
            @click="pick(d.key)">
            <span class="app-copy">
              <span class="app-name" :title="d.label">
                <span class="status-dot" :class="d.online === false ? 'bad' : 'ok'"
                  style="margin-right:7px"></span>{{ d.label }}</span>
              <span class="app-pkg" :title="`${d.address} · ${d.identityHint}`">{{ d.identitySource === 'usb' ? d.identityHint + ' · ' : '' }}{{ d.address }}</span>
            </span>
          </button>
          <span class="device-row-actions">
            <n-button size="tiny" text :disabled="!!busy" :title="`命名连接 ${d.label}（仅此电脑）`" :aria-label="`命名连接 ${d.label}`" @click.stop="edit(d, $event)">命名</n-button>
            <n-button size="tiny" :disabled="!!busy" :title="`重连 ${d.label}`" :aria-label="`重连 ${d.label}`"
              @click.stop="reconnect(d)">
              <template #icon><n-icon :component="RefreshOutline" /></template>
              重连
            </n-button>
            <n-popconfirm @positive-click="remove(d)">
              <template #trigger>
                <n-button size="tiny" type="error" text :disabled="!!busy" :title="`删除 ${d.label}`"
                  :aria-label="`删除 ${d.label}`" @click.stop>删除</n-button>
              </template>
              删除设备 {{ d.label }}？只删这台电脑上的连接记录，不影响手机上的 IDH。
            </n-popconfirm>
          </span>
        </div>
        <div v-if="editingId === d.key" class="connection-editor" @keydown.esc.stop="cancelName">
          <label :for="'connection-name-' + encodeURIComponent(d.key)">连接名称 · 仅此电脑</label>
          <n-input :ref="setNameInput" v-model:value="editName" size="small" :maxlength="64" placeholder="留空恢复默认名称"
            :input-props="{ id: 'connection-name-' + encodeURIComponent(d.key), 'aria-label': '连接名称' }" :disabled="!!busy" @keyup.enter="saveName(d)" />
          <span class="connection-name-actions"><n-button size="tiny" :disabled="!!busy" @click="cancelName">取消</n-button>
            <n-button size="tiny" type="primary" :loading="busy === d.key" :disabled="!!busy" @click="saveName(d)">保存名称</n-button></span>
        </div>
        </div>
      </template>
      <div v-if="!devices.length" class="app-empty">{{ store.devicesLoading ? '正在读取设备…' : '尚未添加设备，可在下面通过 USB 或地址连接。' }}</div>

      <section class="usb-devices" aria-label="USB 设备">
        <div class="usb-devices-head">
          <div class="app-section">USB 设备</div>
          <n-button size="tiny" text :disabled="!!busy" @click.stop="refreshUsb">刷新</n-button>
        </div>
        <p v-if="!usb.length" class="usb-empty">
          {{ store.devicesLoading || busy === 'usb:refresh' ? '正在检测 USB 设备。' : store.devicesFailed ? '未能读取 USB 设备。' : '尚未检测到 USB 设备。' }}
          连接数据线并在手机上信任此电脑后，点“刷新”。仍未找到时，可在终端运行 <code>idh connect usb</code> 诊断。
        </p>
        <div v-for="udid in usb" :key="udid" class="device-row">
          <span class="app-pkg device-usb-id">{{ udid }}</span>
          <span class="device-row-actions">
            <n-button size="tiny" :disabled="!!busy" :aria-label="`添加 USB 设备 ${udid}`" @click.stop="addUsb(udid)">
              添加
            </n-button>
          </span>
        </div>
      </section>

      <div class="device-add">
        <n-input v-model:value="address" size="small" placeholder="设备地址，如 192.168.1.20:8088"
          :input-props="{ 'aria-label': '新设备地址' }" :disabled="busy === 'add'" @keyup.enter="add" />
        <n-button size="small" :disabled="busy === 'add' || !address.trim()" @click="add">添加</n-button>
      </div>
      <div v-if="error" class="device-error" role="alert" :title="error">{{ error }}</div>
    </div>
  </section>
</template>

<style scoped>
.usb-devices-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.usb-empty { margin: 0 8px 8px; color: var(--muted); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.usb-empty code { font-family: ui-monospace, Consolas, monospace; }
.connection-editor { display: flex; flex-direction: column; gap: 7px; margin: 2px 6px 8px; padding: 10px; border: 1px solid var(--line); border-radius: 5px; }
.connection-editor label { color: var(--muted); font-size: 12px; }
.connection-name-actions { display: flex; gap: 6px; justify-content: flex-end; }
.device-entry .device-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
.device-entry .app-item { min-width: 0; width: 100%; overflow: hidden; }
.device-entry .app-copy { min-width: 0; width: 100%; overflow: hidden; }
.device-entry .app-name, .device-entry .app-pkg { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
