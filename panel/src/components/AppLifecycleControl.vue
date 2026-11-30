<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { PlayOutline, StopOutline } from '@vicons/ionicons5';
import { store, refreshApps, refreshAgentHealth, toast } from '../store';
import { prepareAppControl, executeAppControl, type AppControlIntent } from '../appControl';
const app = computed(() => store.apps.find(value => value.bundleId === store.chosenPkg));
const running = computed(() => app.value?.running);
const pending = ref(false), working = ref(false), error = ref('');
const show = computed({ get: () => store.appControlOpen, set: value => { if (value) store.appControlOpen = true; else cancel(); } });
const intent = shallowRef<AppControlIntent | null>(null); let epoch = 0;
const intendedRunning = ref<boolean | undefined>();
const name = computed(() => app.value?.name || store.chosenPkg);
const disabled = computed(() => pending.value || working.value || store.deviceSelecting || store.devicesLoading || !store.selectedDeviceKey || !store.chosenPkg || !!app.value?.historyOnly || store.appsFailed || running.value === undefined);
const label = computed(() => !store.selectedDeviceKey || !store.chosenPkg ? '先选择设备和应用' : app.value?.historyOnly ? '仅历史入口，不能启停应用' : store.appsFailed || running.value === undefined ? '应用运行状态尚未确认' : (running.value ? '终止 ' : '启动 ') + name.value);
watch(() => [store.selectedDeviceKey, store.chosenPkg], () => { epoch++; intent.value = null; intendedRunning.value = undefined; store.appControlOpen = false; pending.value = false; working.value = false; error.value = ''; }, { flush: 'sync' });
onBeforeUnmount(() => { epoch++; store.appControlOpen = false; });
function cancel() { if (working.value) return false; epoch++; intent.value = null; intendedRunning.value = undefined; store.appControlOpen = false; error.value = ''; return false; }
async function prepare(action: 'stop' | 'restart') {
  if (disabled.value) return;
  const request = ++epoch, deviceId = store.selectedDeviceKey, bundleId = store.chosenPkg;
  const before = running.value;
  const current = () => request === epoch && deviceId === store.selectedDeviceKey && bundleId === store.chosenPkg;
  pending.value = true; error.value = '';
  try {
    const value = await prepareAppControl({ deviceId, bundleId, appName: name.value,
      deviceLabel: store.devices.find(device => device.key === deviceId)?.label || deviceId }, action, current);
    if (current()) {
      if (store.deviceSelecting || store.devicesLoading || running.value !== before || (action === 'restart' && before === false && value.processGenerations.length)) {
        toast('应用运行状态已变化，请刷新后重新确认'); void refreshApps(); void refreshAgentHealth(); return;
      }
      intent.value = value; intendedRunning.value = before; store.appControlOpen = true;
    }
  } catch (failure) { if (current()) toast(failure instanceof Error ? failure.message : '无法确认当前进程'); }
  finally { if (current()) pending.value = false; }
}
async function confirm() {
  const value = intent.value; if (!show.value || !value || working.value) return false;
  if (store.deviceSelecting || store.devicesLoading || app.value?.historyOnly || store.appsFailed || running.value !== intendedRunning.value) {
    cancel(); toast('应用运行状态已变化，尚未执行操作，请重新确认'); return false;
  }
  const request = epoch, current = () => request === epoch && value.deviceId === store.selectedDeviceKey && value.bundleId === store.chosenPkg;
  working.value = true; error.value = '';
  try {
    const result = await executeAppControl(value, current);
    if (current()) {
      store.appControlOpen = false; intent.value = null; intendedRunning.value = undefined;
      toast(value.appName + (value.action === 'stop' ? result.stopped === true ? ' 已终止' : ' 终止请求已返回，请核对状态' : result.relaunched === true ? ' 已打开' : ' 启动请求已返回，请核对状态'));
      void refreshApps(); void refreshAgentHealth();
    }
  } catch (failure) { if (current()) { error.value = failure instanceof Error ? failure.message : '操作未确认，请核对实际状态'; void refreshApps(); } }
  finally { if (current()) working.value = false; }
  return false;
}
</script>
<template>
  <span class="app-lifecycle">
    <n-tooltip trigger="hover"><template #trigger><n-button quaternary circle size="small" :loading="pending" :disabled="disabled" :aria-label="label" @click="prepare(running ? 'stop' : 'restart')"><template #icon><n-icon :component="running ? StopOutline : PlayOutline" /></template></n-button></template>{{ label }}</n-tooltip>
  </span>
  <n-modal v-model:show="show" preset="dialog" :title="intent?.action === 'stop' ? '终止应用' : '启动应用'" :mask-closable="!working" :close-on-esc="!working"
    :positive-text="intent?.action === 'stop' ? '确认终止应用' : '确认启动应用'" negative-text="取消" :loading="working" @positive-click="confirm" @negative-click="cancel">
    <template v-if="intent"><p>{{ intent.appName }} · {{ intent.bundleId }}</p><p class="muted">{{ intent.deviceLabel }} · {{ intent.processGenerations.length ? `已确认 ${intent.processGenerations.length} 个在线引擎` : '当前无在线引擎，将按应用身份操作' }}</p><p>{{ intent.action === 'stop' ? '这会结束应用进程，不是暂停记录或卸载 Agent。' : '这会打开应用；如果设备发现已有进程，会先结束该进程再重新打开。不会仅保存配置。' }}</p></template>
    <p v-if="error" class="capture-error" role="alert">{{ error }}</p>
  </n-modal>
</template>
<style scoped>.app-lifecycle{display:inline-flex;flex:none;align-items:center;gap:2px}.app-lifecycle .n-button{width:30px;height:30px}.capture-error{color:var(--danger)}</style>
