<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { PlayOutline, StopOutline, EllipsisHorizontalOutline } from '@vicons/ionicons5';
import { store, refreshApps, refreshAgentHealth, toast } from '../store';
import { prepareAppControl, executeAppControl, type AppControlIntent } from '../appControl';
const app = computed(() => store.apps.find(value => value.bundleId === store.chosenPkg));
const running = computed(() => app.value?.running);
const pending = ref(false), working = ref(false), error = ref('');
const show = computed({ get: () => store.appControlOpen, set: value => { store.appControlOpen = value; } });
const intent = shallowRef<AppControlIntent | null>(null); let epoch = 0;
const name = computed(() => app.value?.name || store.chosenPkg);
const disabled = computed(() => pending.value || working.value || !store.selectedDeviceKey || !store.chosenPkg || !!app.value?.historyOnly || running.value === undefined);
const label = computed(() => running.value ? '结束 ' + name.value : '启动 ' + name.value);
watch(() => [store.selectedDeviceKey, store.chosenPkg], () => { epoch++; intent.value = null; show.value = false; pending.value = false; working.value = false; error.value = ''; }, { flush: 'sync' });
async function prepare(action: 'stop' | 'restart') {
  if (disabled.value) return;
  const request = ++epoch, deviceId = store.selectedDeviceKey, bundleId = store.chosenPkg;
  const current = () => request === epoch && deviceId === store.selectedDeviceKey && bundleId === store.chosenPkg;
  pending.value = true; error.value = '';
  try {
    const value = await prepareAppControl({ deviceId, bundleId, appName: name.value,
      deviceLabel: store.devices.find(device => device.key === deviceId)?.label || deviceId }, action, current);
    if (current()) { intent.value = value; show.value = true; }
  } catch (failure) { if (current()) toast(failure instanceof Error ? failure.message : '无法确认当前进程'); }
  finally { if (current()) pending.value = false; }
}
async function confirm() {
  const value = intent.value; if (!value || working.value) return false;
  const request = epoch, current = () => request === epoch && value.deviceId === store.selectedDeviceKey && value.bundleId === store.chosenPkg;
  working.value = true; error.value = '';
  try {
    const result = await executeAppControl(value, current);
    if (current()) {
      show.value = false; intent.value = null;
      toast(value.appName + (value.action === 'stop' ? result.stopped === true ? ' 已结束' : ' 结束请求已返回，请核对状态' : result.relaunched === true ? ' 已重新启动' : ' 启动请求已返回，请核对状态'));
      void refreshApps(); void refreshAgentHealth();
    }
  } catch (failure) { if (current()) { error.value = failure instanceof Error ? failure.message : '操作未确认，请核对实际状态'; void refreshApps(); } }
  finally { if (current()) working.value = false; }
  return false;
}
defineExpose({ prepare });
</script>
<template>
  <span class="app-lifecycle">
    <n-tooltip trigger="hover"><template #trigger><n-button quaternary circle size="small" :loading="pending" :disabled="disabled" :aria-label="label" @click="prepare(running ? 'stop' : 'restart')"><template #icon><n-icon :component="running ? StopOutline : PlayOutline" /></template></n-button></template>{{ label }}</n-tooltip>
    <n-dropdown trigger="click" :disabled="disabled" :options="[{ label: '重新启动应用', key: 'restart' }]" @select="prepare('restart')"><n-button quaternary circle size="small" aria-label="应用操作" :disabled="disabled"><template #icon><n-icon :component="EllipsisHorizontalOutline" /></template></n-button></n-dropdown>
  </span>
  <n-modal v-model:show="show" preset="dialog" :title="intent?.action === 'stop' ? '结束应用' : '启动或重启应用'" :mask-closable="!working" :close-on-esc="!working"
    :positive-text="intent?.action === 'stop' ? '确认结束应用' : '确认启动或重启'" negative-text="取消" :loading="working" @positive-click="confirm">
    <template v-if="intent"><p>{{ intent.appName }} · {{ intent.bundleId }}</p><p class="muted">{{ intent.deviceLabel }} · {{ intent.processGenerations.length ? `已确认 ${intent.processGenerations.length} 个在线引擎` : '当前无在线引擎，将按应用身份操作' }}</p><p>{{ intent.action === 'stop' ? '这会结束应用进程，不是暂停记录或卸载 Agent。' : '这会结束现有应用进程并重新打开，不会仅保存配置。' }}</p></template>
    <p v-if="error" class="capture-error" role="alert">{{ error }}</p>
  </n-modal>
</template>
<style scoped>.app-lifecycle{display:inline-flex;flex:none;align-items:center;gap:2px}.app-lifecycle .n-button{width:30px;height:30px}.capture-error{color:var(--danger)}</style>
