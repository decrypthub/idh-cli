<script setup lang="ts">
import { useAppearance, isDark } from './appearance';
useAppearance();
import { computed, ref, watch } from 'vue';
import { darkTheme, zhCN, dateZhCN, NAlert, NModal, type GlobalThemeOverrides } from 'naive-ui';
import type { Component } from 'vue';
import {
  LockClosedOutline, HardwareChipOutline, WifiOutline, KeyOutline, FolderOutline, CubeOutline,
  SettingsOutline, ChevronBackOutline, ChevronDownOutline, CodeSlashOutline,
} from '@vicons/ionicons5';
import { store, chooseDevice, toasts, panelDisplay, savePanelDisplay } from './store';
import { appIconUrl } from './api';
import { isCryptoEvent } from './eventSemantics';
import { settingsDraftRevision, readSettingsDraft, settingsScope, settingsChanges } from './captureSettings';
import ravenUrl from './assets/raven.svg';
import DeviceMenu from './components/DeviceMenu.vue';
import AppDialog from './components/AppDialog.vue';
import AppLifecycleControl from './components/AppLifecycleControl.vue';
import HelpDialog from './components/HelpDialog.vue';
import CapturePanel from './components/CapturePanel.vue';
import FilesPanel from './components/FilesPanel.vue';
import DumpPanel from './components/DumpPanel.vue';
import SymbolsPanel from './components/SymbolsPanel.vue';
import SettingsPanel from './components/SettingsPanel.vue';

const appControl = ref<{ prepare: (action: 'stop' | 'restart') => void } | null>(null);
const draftCount = computed(() => { settingsDraftRevision.value; const draft=readSettingsDraft(settingsScope(store.selectedDeviceKey,store.chosenPkg)); return draft ? settingsChanges(draft.base,draft.settings).length : 0; });
type ViewKey = 'cc' | 'sy' | 'nt' | 'kc' | 'files' | 'symbols' | 'dump' | 'settings';
const ICONS: Record<string, Component> = {
  cc: LockClosedOutline, sy: HardwareChipOutline, nt: WifiOutline, kc: KeyOutline,
  files: FolderOutline, symbols: CodeSlashOutline, dump: CubeOutline, settings: SettingsOutline,
  collapse: ChevronBackOutline,
};
const NAV: Array<{ key: ViewKey; label: string }> = [
  { key: 'cc', label: '加解密' },
  { key: 'sy', label: '系统' },
  { key: 'nt', label: '网络' },
  { key: 'kc', label: 'Keychain' },
  { key: 'files', label: '文件' },
  { key: 'symbols', label: '符号' },
  { key: 'dump', label: 'Dump' },
];

// 页面内部不再画标题（侧栏高亮已经说明当前板块），板块名留在 Tab 标题上，
// 多开几个面板时仍分得清，读屏也还能拿到页面名。
const VIEW_TITLES: Record<ViewKey, string> = {
  cc: '加解密', sy: '系统', nt: '网络', kc: 'Keychain', files: '文件', symbols: '符号', dump: 'Dump', settings: '设置',
};
watch(() => store.view, (v, previous) => {
  if (v === 'settings') { store.view = previous && previous !== 'settings' ? previous : 'cc'; store.settingsOpen = true; return; }
  document.title = `IDH · ${VIEW_TITLES[v] ?? ''}`;
}, { immediate: true });
function openSettings() { store.settingsSection = ''; store.settingsFocusGroup = ''; store.settingsOpen = true; }
function openBoardSettings() { store.settingsSection = ''; store.settingsFocusGroup = ({ cc: 'DIGEST', sy: 'FILE_OPEN', nt: 'NETWORK', kc: 'KEYCHAIN' } as Record<string,string>)[store.view] || ''; store.settingsOpen = true; }
const loadedCounts = computed(() => {
  const counts: Record<string, number> = { cc: 0, sy: 0, nt: 0, kc: 0 };
  for (const event of store.capItems) {
    const key = isCryptoEvent(event) ? 'cc' : event.category === 6 ? 'nt' : event.category === 7 ? 'kc' : [4, 5].includes(event.category) ? 'sy' : null;
    if (key) counts[key]++;
  }
  return counts;
});

const wsText = computed(() =>
  store.wsState === 'live' ? '电脑服务在线' : store.wsState === 'fail' ? '连接异常' : '正在连接…');
const wsCls = computed(() =>
  `status-dot ${store.wsState === 'live' ? 'ok' : store.wsState === 'fail' ? 'bad' : ''}`);

const chosenApp = computed(() => store.apps.find(a => a.bundleId === store.chosenPkg));
const appLabel = computed(() => chosenApp.value?.name || (store.chosenPkg ? '当前应用' : '未选择 APP'));
const appInitial = computed(() => (appLabel.value[0] ?? '?'));

const captureKind = computed(() => ({ cc: 'crypto', sy: 'system', nt: 'net', kc: 'keychain' } as const)[store.view as 'cc' | 'sy' | 'nt' | 'kc']);
const boardOptions = [...NAV.map(({ key: value, label }) => ({ value, label })), { value: 'settings', label: '设置' }];

function toggleRail() {
  savePanelDisplay({ ...panelDisplay, rail: !panelDisplay.rail });
}

// Use the same surface tokens for Naive's teleported menus, inputs and dialogs.
const themeOverrides = computed<GlobalThemeOverrides>(() => {
  const fg = isDark.value ? '#ececf1' : '#0d0d0d';
  const paper = isDark.value ? '#171717' : '#ffffff';
  const border = isDark.value ? '#2a2a2a' : '#e5e5e5';
  // Official site: monochrome controls; green is a signal/link/focus color.
  const accent = fg;
  const focus = isDark.value ? '#10a37f' : '#0b7a5f';
  return {
    common: { primaryColor:accent, primaryColorSuppl:accent, primaryColorHover:isDark.value?'#ffffff':'#333333',
      primaryColorPressed:fg, textColorBase:fg, bodyColor:isDark.value?'#0d0d0d':'#ffffff',
      cardColor:paper, modalColor:paper, popoverColor:paper, inputColor:paper, borderColor:border,
      dividerColor:isDark.value?'#2a2a2a':'#ececf1', borderRadius:'4px', fontSize:'13px',
      fontFamily:'"DH Sans","Noto Sans SC",-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif' },
    Input:{color:paper,colorHover:paper,colorFocus:paper,textColor:fg,placeholderColor:isDark.value?'#8e8ea0':'#6e6e80',
      border:'1px solid '+border,borderHover:'1px solid '+accent,borderFocus:'1px solid '+focus,
      boxShadowFocus:'none',heightSmall:'32px',heightMedium:'34px'},
    Select:{peers:{InternalSelection:{color:paper,colorActive:paper,textColor:fg,
      border:'1px solid '+border,borderHover:'1px solid '+accent,borderActive:'1px solid '+accent,borderFocus:'1px solid '+focus,
      heightSmall:'32px',heightMedium:'34px',borderRadius:'4px'}}},
    Button:{textColorPrimary:paper,textColorHoverPrimary:paper,textColorPressedPrimary:paper},
    Radio: {
      buttonColor:paper, buttonColorActive:accent, buttonTextColorActive:paper, buttonTextColorHover:fg,
      buttonBorderColor:border, buttonBorderColorActive:accent,
    },
    Checkbox: { checkMarkColor:paper },
    Switch: {
      railColor:isDark.value?'#8e8ea0':'#6e6e80', railColorActive:fg,
      buttonColor:isDark.value?'#0d0d0d':'#ffffff',
    },
  };
});
</script>

<template>
  <n-config-provider :theme="isDark ? darkTheme : null" :theme-overrides="themeOverrides" :locale="zhCN" :date-locale="dateZhCN">
  <div class="app-shell">
    <aside class="side" :class="{ rail: panelDisplay.rail }">
      <div class="side-brand">
        <span class="hdr-mark brand-mark"><img :src="ravenUrl" alt=""><n-tooltip trigger="hover" placement="right"><template #trigger><span :class="['brand-service-status', wsCls]" role="status" tabindex="0" :aria-label="wsText"></span></template>{{ wsText }}</n-tooltip></span>
        <span class="side-title">IDH</span>
      </div>
      <nav class="side-nav ui-nav" aria-label="主导航">
        <n-button v-for="item in NAV" :key="item.key" quaternary block class="rail-action"
          :class="{ selected: store.view === item.key }" :title="item.label" :aria-label="item.label"
          :aria-current="store.view === item.key ? 'page' : undefined" @click="store.view = item.key">
          <span class="rail-line"><n-icon size="17" :component="ICONS[item.key]" />
            <span class="rail-caption">{{ item.label }}</span><span v-if="item.key in loadedCounts" class="nav-event-count" title="本机已加载记录，不是全部归档" :aria-label="item.label + '已加载记录数量'">{{ loadedCounts[item.key].toLocaleString('zh-CN') }}</span>
          </span>
        </n-button>
      </nav>
      <div class="side-foot">
        <n-button quaternary block class="rail-action" :class="{ selected: store.settingsOpen }"
          title="设置" aria-label="设置" :aria-expanded="store.settingsOpen" @click="openSettings">
          <span class="rail-line"><n-icon size="17" :component="ICONS.settings" /><span class="rail-caption">设置</span></span>
        </n-button>
        <n-button quaternary block class="rail-action side-collapse" :aria-expanded="!panelDisplay.rail"
          :title="panelDisplay.rail ? '展开导航' : '收起导航'" :aria-label="panelDisplay.rail ? '展开导航' : '收起导航'" @click="toggleRail">
          <span class="rail-line"><n-icon size="17" :component="ICONS.collapse" /><span class="rail-caption">收起</span></span>
        </n-button>
      </div>
    </aside>

    <div class="main-col">
      <header class="topbar">
        <div class="mobile-board-picker"><n-select v-model:value="store.view" size="small" aria-label="切换板块" :options="boardOptions" /></div>
        <DeviceMenu :devices="store.devices" :failed="store.devicesFailed" :selected="store.selectedDeviceKey"
          @select="chooseDevice" />
        <div class="header-actions">
          <section class="app-context">
            <button type="button" class="process-trigger" title="选择应用" aria-label="选择应用" @click="store.appDialogOpen = true">
              <span class="proc-primary">
                <span class="app-face proc-face">
                  <span class="app-dialog-letter">{{ appInitial }}</span>
                  <img v-if="store.chosenPkg && chosenApp && !chosenApp.historyOnly" :src="appIconUrl(store.chosenPkg)"
                    alt="" @error="($event.target as HTMLElement).style.display = 'none'" />
                </span>
                <span class="proc-text">
                  <span id="procLabel">{{ appLabel }}</span>
                  <small v-if="chosenApp?.historyOnly" class="history-context">仅历史入口</small>
                  <span class="proc-pkg">{{ store.chosenPkg }}</span>
                </span>
              </span>
              <span class="menu-chevron"><n-icon size="11" :component="ChevronDownOutline" /></span>
            </button>
            <AppLifecycleControl ref="appControl" />
          </section>
        </div>
        <div class="topbar-tools"><n-button v-if="captureKind" quaternary size="small" aria-label="当前板块采集设置" @click="openBoardSettings"><template #icon><n-icon :component="SettingsOutline" /></template>采集设置</n-button><HelpDialog /></div>
      </header>

      <button v-if="draftCount && !store.settingsOpen" class="draft-reminder" aria-label="查看未应用设置" @click="store.settingsOpen = true">{{ draftCount }} 项设置未应用<span>返回设置检查草稿 →</span></button>
      <main class="panel-body">
        <KeepAlive :max="4">
          <CapturePanel v-if="store.view === 'cc'" key="crypto" kind="crypto" />
          <CapturePanel v-else-if="store.view === 'sy'" key="system" kind="system" />
          <CapturePanel v-else-if="store.view === 'nt'" key="net" kind="net" />
          <CapturePanel v-else-if="store.view === 'kc'" key="keychain" kind="keychain" />
        </KeepAlive>
        <FilesPanel v-if="store.view === 'files'" />
        <SymbolsPanel v-if="store.view === 'symbols'" />
        <DumpPanel v-if="store.view === 'dump'" />
      </main>
    </div>

    <n-modal v-model:show="store.settingsOpen" preset="card" aria-label="设置" class="settings-modal ui-window"
      :style="{ width: 'min(1040px, calc(100vw - 24px))', height: 'min(740px, calc(100dvh - 48px))' }"
      :content-style="{ padding: '0', overflow: 'hidden', display: 'flex', minHeight: '0' }">
      <template #header><div class="settings-dialog-title"><span>设置</span><span v-if="store.chosenPkg" class="settings-dialog-target" :title="store.chosenPkg">{{ appLabel }}</span></div></template>
      <SettingsPanel />
    </n-modal>
    <AppDialog :show="store.appDialogOpen" @close="store.appDialogOpen = false" @control="appControl?.prepare($event)" />
    <div class="panel-messages" role="status" aria-live="polite">
      <TransitionGroup name="notice">
        <n-alert v-for="t in toasts" :key="t.id" :show-icon="false">{{ t.text }}</n-alert>
      </TransitionGroup>
    </div>
  </div>
  </n-config-provider>
</template>

<style scoped>
.history-context { color:var(--muted); font-size:11px; white-space:nowrap; }
.draft-reminder { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:9px 20px; border:0; border-bottom:1px solid var(--line); background:var(--surface); color:var(--text); font:inherit; font-size:12px; cursor:pointer; text-align:left; }
.draft-reminder span { color:var(--muted); }
.draft-reminder:focus-visible { outline:2px solid var(--accent); outline-offset:-3px; }
</style>
