<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { NPopconfirm } from 'naive-ui';
import { store, panelDisplay, savePanelDisplay, hiddenHooks, hiddenPreference, hiddenConnectionOffer, captureConnectionMigration, importConnectionHidden, resetHidden, retryHiddenSave, reloadHidden, importLegacyHidden, toast } from '../store';
import { summarize, hiddenRuleLabel } from '../observations';
import { setHidden } from '../store';
import { setAppearance, appearance } from '../appearance';
import CaptureSettingsPanel from './CaptureSettingsPanel.vue';
import PanelPreferencesTransfer from './PanelPreferencesTransfer.vue';

type SettingsTab = 'capture' | 'display' | 'preferences' | 'advanced';
const activeTab = ref<SettingsTab>(store.settingsSection === 'display' ? 'display' : 'capture');
watch(() => store.settingsSection, section => { if (section === 'display') activeTab.value = 'display'; });
function selectTab(tab: SettingsTab) { activeTab.value = tab; store.settingsSection = tab === 'display' ? 'display' : ''; }
const density = computed(() => panelDisplay.density);
const timeFmt = computed(() => panelDisplay.time);

function setDensity(v: 'standard' | 'compact') {
  savePanelDisplay({ ...panelDisplay, density: v });
}
function setTime(v: 'time' | 'date') {
  savePanelDisplay({ ...panelDisplay, time: v });
}

// 已隐藏的算法/Hook：从当前记录汇总，允许恢复显示
const hiddenList = computed(() => {
  const items = new Map(summarize(store.capItems, hiddenHooks).map(item => [item.key, item]));
  return [...hiddenHooks].map(key => ({ key, name: items.get(key)?.name ?? hiddenRuleLabel(key), count: items.get(key)?.count ?? 0 }));
});
const hiddenCount = computed(() => hiddenHooks.size);
const expandHidden = ref(false);

function showAgain(key: string) {
  const saved = setHidden(key, true);
  toast(saved ? '已恢复显示' : (hiddenPreference.readFailed || hiddenPreference.externalChanged ? '请先重新读取显示规则' : '本次已恢复显示，但未能保存到浏览器'));
}
function resetAllHidden() {
  const saved = resetHidden();
  toast(saved ? '已恢复全部显示' : '仅本次恢复显示，未能保存到浏览器');
}
function retrySave() { toast(retryHiddenSave() ? '显示规则已保存' : '仍无法保存，请检查浏览器存储'); }
function importOld() { toast(importLegacyHidden() ? '已导入当前目标和 App' : '仅本次导入，未能保存到浏览器'); }
let connectionMigration: ReturnType<typeof captureConnectionMigration> | null = null;
function prepareConnectionMigration(show: boolean) { if (show) connectionMigration = captureConnectionMigration(); }
function importConnection() { const target = connectionMigration; connectionMigration = null; toast(importConnectionHidden(target) ? '已迁移到当前 USB 标识和 App' : '迁移未保存；目标、旧规则或存储状态已变化，请重新确认'); }
const displayDevice = computed(() => store.devices.find(d => d.key === store.selectedDeviceKey));
const displayOwner = computed(() => displayDevice.value?.identitySource === 'usb' ? 'USB标识' : '当前连接');
const displayTarget = computed(() => store.apps.find(a => a.bundleId === store.chosenPkg)?.name || store.chosenPkg);
const canEditDisplay = computed(() => !!store.selectedDeviceKey && !!store.chosenPkg && !hiddenPreference.readFailed && !hiddenPreference.externalChanged);
</script>

<template>
  <div class="settingspane set-page-shell">
    <nav class="settings-side-tabs" aria-label="设置分类">
      <button v-for="tab in [{ key: 'capture', title: '采集与 Hook' }, { key: 'display', title: '显示筛选' }, { key: 'preferences', title: '界面偏好' }, { key: 'advanced', title: '高级' }]"
        :key="tab.key" type="button" class="settings-side-tab" :class="{ active: activeTab === tab.key }"
        :aria-current="activeTab === tab.key ? 'page' : undefined" @click="selectTab(tab.key as SettingsTab)">{{ tab.title }}</button>
    </nav>
    <div class="set-main settings-content">
    <h1 class="sr-only">设置</h1>
    <CaptureSettingsPanel v-if="activeTab === 'capture'" />
    <section v-if="activeTab === 'preferences'" class="set-card">
      <h3>面板偏好</h3>
      <div class="set-row">
        <span>主题</span>
        <n-radio-group size="small" :value="appearance" @update:value="setAppearance">
          <n-radio-button value="system">跟随系统</n-radio-button>
          <n-radio-button value="light">浅色</n-radio-button>
          <n-radio-button value="dark">深色</n-radio-button>
        </n-radio-group>
      </div>
      <div class="set-row">
        <span>列表密度</span>
        <n-radio-group size="small" :value="density" @update:value="setDensity">
          <n-radio-button value="standard">标准</n-radio-button>
          <n-radio-button value="compact">紧凑</n-radio-button>
        </n-radio-group>
      </div>
      <div class="set-row">
        <span>时间格式</span>
        <n-radio-group size="small" :value="timeFmt" @update:value="setTime">
          <n-radio-button value="time">时刻</n-radio-button>
          <n-radio-button value="date">日期+时刻</n-radio-button>
        </n-radio-group>
      </div>
    </section>

    <section v-if="activeTab === 'advanced'" class="set-card"><PanelPreferencesTransfer /></section>
    <section v-if="activeTab === 'display'" class="set-card" id="display-rules" tabindex="-1" aria-labelledby="display-rules-title">
      <h3 id="display-rules-title">显示筛选</h3>
      <p class="display-scope">{{ displayDevice?.label || '当前目标' }} / {{ displayTarget || '先选择应用' }} · 按{{ displayOwner }}和 App 保存，不影响采集</p>
      <div v-if="hiddenPreference.readFailed || hiddenPreference.saveFailed || hiddenPreference.externalChanged" class="display-warning" role="status">
        <span>{{ hiddenPreference.readFailed ? '无法读取显示规则；未覆盖原值。' : hiddenPreference.externalChanged ? '其他窗口已修改规则；本次更改尚未保存。' : '本次显示已更改，但未能保存；刷新可能丢失。' }}</span>
        <n-button v-if="hiddenPreference.saveFailed && !hiddenPreference.externalChanged" size="tiny" @click="retrySave">重试保存</n-button>
        <n-popconfirm v-if="hiddenPreference.saveFailed" @positive-click="reloadHidden">
          <template #trigger><n-button size="tiny">重新读取</n-button></template>
          放弃本次未保存的显示规则，读取浏览器已存规则？
        </n-popconfirm>
        <n-button v-else size="tiny" @click="reloadHidden">重新读取</n-button>
      </div>
      <div v-if="hiddenConnectionOffer.keys.length || hiddenConnectionOffer.readFailed" class="legacy-display">
        <span>{{ hiddenConnectionOffer.readFailed ? '无法读取本连接旧规则，未迁移。' : `发现${hiddenConnectionOffer.keys.length}项仅按旧连接保存的规则，尚未迁移。` }}</span>
        <n-popconfirm v-if="hiddenConnectionOffer.keys.length" @update:show="prepareConnectionMigration" @positive-click="importConnection">
          <template #trigger><n-button size="tiny" :disabled="!canEditDisplay">迁移本连接旧规则</n-button></template>
          确认旧规则属于当前手机后，复制到当前USB标识和App；保留原值，不自动跟随端口迁移。
        </n-popconfirm>
      </div>
      <div v-if="hiddenPreference.legacyKeys.length" class="legacy-display">
        <span>发现 {{ hiddenPreference.legacyKeys.length }} 项旧显示规则，尚未分配设备。</span>
        <n-button size="tiny" :disabled="!canEditDisplay" @click="importOld">导入当前目标</n-button>
        <n-button size="tiny" text @click="resetAllHidden">不导入</n-button>
      </div>
      <div class="set-row">
        <span>已隐藏 {{ hiddenCount }} 项</span>
        <span>
          <n-button v-if="hiddenCount" size="tiny" tertiary @click="expandHidden = !expandHidden">{{ expandHidden ? '收起' : '查看' }}</n-button>
          <n-button v-if="hiddenCount" size="tiny" type="primary" text :disabled="!canEditDisplay" @click="resetAllHidden">全部恢复</n-button>
          <n-popconfirm v-if="hiddenPreference.readFailed" @positive-click="resetAllHidden">
            <template #trigger><n-button size="tiny">重置显示规则</n-button></template>
            备份可读取的旧规则并恢复全部显示；不删除记录或关闭采集。
          </n-popconfirm>
        </span>
      </div>
      <p v-if="!hiddenCount" class="display-scope">从记录详情的“⋯”菜单隐藏记录类型，已隐藏项可在此恢复；仅影响显示，不改变采集或设备记录。</p>
      <div v-if="expandHidden" class="hidden-list">
        <div v-for="item in hiddenList" :key="item.key" class="hidden-row">
          <span :title="item.key">{{ item.name }}</span>
          <n-button size="tiny" text type="primary" :disabled="!canEditDisplay" @click="showAgain(item.key)">恢复</n-button>
        </div>
      </div>
    </section>
    </div>
  </div>
</template>

<style scoped>
.settingspane { padding: 18px 22px; overflow: auto; display: flex; flex-direction: column; gap: 14px; max-width: 1100px; width:100%; }
.set-card {
  max-width:720px;
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 14px 16px;
  background: var(--surface);
}
.set-card h3 { margin: 0 0 10px; font-size: 13px; }
.set-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 0; font-size: 12.5px; }
.set-row > span:last-child { display: flex; gap: 8px; align-items: center; }
.scope-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.scope-chip {
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 11.5px;
}
.mono { font-family: ui-monospace, Consolas, monospace; }
.display-scope { margin: 0 0 8px; font-size: 12px; color: var(--text-secondary, #65717c); overflow-wrap: anywhere; }
.display-warning, .legacy-display { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 0; font-size: 12px; }
.display-warning { color: var(--warning-color, #9c681d); }
.hidden-list { margin-top: 8px; display: flex; flex-direction: column; gap: 4px; }
.hidden-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; min-width: 0; font-size: 12px; }
.hidden-row > span { min-width: 0; overflow-wrap: anywhere; }
.hidden-row button { flex: none; }
.all-settings { align-self: flex-start; }
</style>
