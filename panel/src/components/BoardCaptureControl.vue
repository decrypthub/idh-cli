<script setup lang="ts">
import { computed, ref, shallowRef, watch, onMounted, onBeforeUnmount } from 'vue';
import { NTooltip, NSwitch } from 'naive-ui';
import { store, toast } from '../store';
import { getAppSettings, type AppSettingsSnapshot } from '../api';
import { readSettingsDraft, settingsScope, settingsDraftRevision, settingsChanges } from '../captureSettings';
import { BOARD_LABEL, boardCaptureState, pausedBoardMatches, readBoardPause, rememberBoardPause, setBoardCapture, type CaptureBoard, type PausedBoard } from '../boardCapture';

const props = defineProps<{ kind: CaptureBoard }>();
const snapshot = shallowRef<AppSettingsSnapshot | null>(null), loading = ref(false), busy = ref(false), readError = ref(''), operationError = ref('');
const pause = shallowRef<PausedBoard>();
const scope = computed(() => settingsScope(store.selectedDeviceKey, store.chosenPkg) + '\0' + props.kind);
const target = () => ({ deviceId: store.selectedDeviceKey, bundleId: store.chosenPkg, board: props.kind });
const dirty = computed(() => { settingsDraftRevision.value; const draft = readSettingsDraft(settingsScope(store.selectedDeviceKey, store.chosenPkg));
  return !!draft && settingsChanges(draft.base, draft.settings).length > 0; });
const deviceConfirmed = computed(() => !store.devicesFailed && !store.deviceSelecting
  && store.devices.find(device => device.key === store.selectedDeviceKey)?.online === true);
const initialLoading = computed(() => loading.value && !snapshot.value);
const state = computed(() => boardCaptureState(snapshot.value, props.kind, pause.value, {
  deviceId: store.selectedDeviceKey, loading: initialLoading.value, offline: !deviceConfirmed.value, error: readError.value, dirty: dirty.value, editing: store.settingsOpen,
}));
const hint = computed(() => busy.value ? '正在确认并保存当前板块采集配置，请等待结果；不会自动重发'
  : operationError.value ? operationError.value + '；' + state.value.hint : state.value.hint);
let generation = 0, readSequence = 0, disposed = false, controller: AbortController | null = null, timer: ReturnType<typeof setInterval> | undefined;

async function load() {
  if (disposed || busy.value || loading.value || !store.selectedDeviceKey || !store.chosenPkg || !deviceConfirmed.value) return;
  const key = scope.value, token = generation, readToken = ++readSequence, device = store.selectedDeviceKey, bundle = store.chosenPkg;
  const request = new AbortController(); controller = request; loading.value = true;
  try {
    const result = await getAppSettings(bundle, device, request.signal);
    if (disposed || busy.value || generation !== token || readToken !== readSequence || key !== scope.value || request.signal.aborted) return;
    if (result.bundleId !== bundle) throw new Error('配置回执与当前应用不一致');
    snapshot.value = result;
    const memo = readBoardPause(target());
    if (memo && !pausedBoardMatches(memo, result, props.kind, device)) rememberBoardPause(target());
    pause.value = readBoardPause(target());
    readError.value = '';
  } catch (error) {
    if (!disposed && !busy.value && generation === token && readToken === readSequence && key === scope.value && !request.signal.aborted) readError.value = (error as Error).message;
  } finally {
    if (generation === token && readToken === readSequence && key === scope.value) { loading.value = false; controller = null; }
  }
}

async function toggle(enabled: boolean) {
  if (busy.value || state.value.disabled || !snapshot.value) return;
  const key = scope.value, token = generation, target = { deviceId: store.selectedDeviceKey, bundleId: store.chosenPkg, board: props.kind };
  const current = () => !disposed && generation === token && scope.value === key;
  // The explicit operation wins over a background read, even if abort is ignored.
  readSequence++; controller?.abort(); controller = null; loading.value = false;
  busy.value = true; operationError.value = '';
  try {
    const result = await setBoardCapture(target, snapshot.value, enabled, pause.value, { current, hasDraft: () => dirty.value || store.settingsOpen });
    if (!current()) return;
    rememberBoardPause(target, result.pause); pause.value = readBoardPause(target);
    snapshot.value = result.snapshot;
    toast(result.snapshot.status === 'applied' ? `${BOARD_LABEL[target.board]}采集${enabled ? '配置已恢复' : '已暂停'}` : '采集配置已保存，等待引擎确认');
  } catch (error) {
    if (current()) { operationError.value = (error as Error).message; toast('采集操作未全部确认：' + operationError.value); }
  } finally {
    if (current()) { busy.value = false; await load(); }
  }
}

watch(scope, () => { generation++; readSequence++; controller?.abort(); controller = null; snapshot.value = null; loading.value = false; busy.value = false;
  pause.value = readBoardPause(target()); readError.value = ''; operationError.value = ''; void load(); }, { immediate: true });
watch(() => [store.agentCheckedAt, deviceConfirmed.value, store.settingsOpen], () => { if (!store.settingsOpen) void load(); });
onMounted(() => { timer = setInterval(() => { if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void load(); }, 2000); });
onBeforeUnmount(() => { disposed = true; generation++; controller?.abort(); if (timer) clearInterval(timer); });
</script>

<template>
  <n-tooltip trigger="hover">
    <template #trigger>
      <div class="board-capture-control" :aria-disabled="busy || state.disabled" :aria-busy="busy || initialLoading">
        <span class="board-capture-label" aria-live="polite">{{ state.label }}</span>
        <n-switch :value="state.checked" :loading="busy || initialLoading" :disabled="busy || state.disabled"
          :aria-disabled="busy || state.disabled" :aria-busy="busy || initialLoading"
          :aria-label="BOARD_LABEL[kind] + '采集总开关'" @update:value="toggle" />
      </div>
    </template>
    {{ hint }}
  </n-tooltip>
</template>

<style scoped>
.board-capture-control { display:flex;align-items:center;gap:9px;white-space:nowrap }
.board-capture-label { font-size:12px;color:var(--muted) }
@media(max-width:600px) { .board-capture-label { display:none } }
</style>
