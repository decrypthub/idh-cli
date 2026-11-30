<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue';
import { appearance } from '../appearance';
import { panelDisplay } from '../store';
import { parsePanelPreferences, readPreferenceStorage, persistPanelPreferences, type PanelPreferences, type PreferenceSnapshot } from '../panelPreferences';
const fileInput=ref<HTMLInputElement|null>(null),busy=ref(false),error=ref(''),notice=ref(''),blocked=ref(false);
const preview=ref<null|{name:string;value:PanelPreferences;before:PreferenceSnapshot}>(null);
let disposed=false,readGeneration=0;
onBeforeUnmount(()=>{disposed=true;readGeneration++;});
function download() {
  error.value='';notice.value='';
  const value=parsePanelPreferences({format:'idh.panel.preferences',schemaVersion:1,appearance:appearance.value,display:{...panelDisplay}});
  const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download='idh-panel-preferences.json';document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  notice.value='已发起下载，请查看浏览器下载';
}
async function selectFile(event:Event) {
  const input=event.target as HTMLInputElement,file=input.files?.[0];input.value='';if(!file||busy.value)return;
  const token=++readGeneration;busy.value=true;error.value='';notice.value='';preview.value=null;blocked.value=false;
  try { if(file.size>16*1024)throw Error('偏好文件超过 16 KiB，未读取');const value=parsePanelPreferences(JSON.parse(await file.text()));if(disposed||token!==readGeneration)return;preview.value={name:file.name,value,before:readPreferenceStorage(localStorage)}; }
  catch(e){if(!disposed&&token===readGeneration)error.value=e instanceof Error?e.message:'无法读取偏好文件';}finally{if(!disposed&&token===readGeneration)busy.value=false;}
}
function confirmImport() {
  if(disposed||!preview.value||busy.value||blocked.value)return;busy.value=true;error.value='';
  try {const value=persistPanelPreferences(localStorage,preview.value.before,preview.value.value);Object.assign(panelDisplay,value.display);appearance.value=value.appearance;preview.value=null;notice.value='已导入并确认保存到当前浏览器';}
  catch(e){blocked.value=true;error.value=e instanceof Error?e.message:'导入未确认';}finally{busy.value=false;}
}
</script>
<template>
 <section class="panel-preferences-transfer" aria-label="面板偏好导入导出">
  <h3>偏好备份</h3><div class="transfer-actions"><n-button size="small" secondary :disabled="busy" @click="download">导出面板偏好</n-button><n-button size="small" secondary :disabled="busy" @click="fileInput?.click()">导入面板偏好…</n-button></div>
  <input ref="fileInput" type="file" accept=".json,application/json" class="sr-only" aria-label="选择面板偏好文件" :disabled="busy" @change="selectFile" />
  <p class="transfer-note">仅包含此浏览器的主题与列表偏好，不包含设备连接、Hook 选择或采集记录。应用配置在“高级 → 导入与导出”中单独备份。</p>
  <p v-if="notice" role="status">{{notice}}</p><p v-if="error && !preview" role="alert" class="transfer-error">{{error}}</p>
  <n-modal :show="!!preview" preset="card" title="导入面板偏好" aria-label="导入面板偏好" :closable="!busy" :mask-closable="!busy" :close-on-esc="!busy" :style="{width:'min(480px,calc(100vw - 24px))'}" @update:show="!$event && !busy && (preview=null)">
   <template v-if="preview"><p>{{preview.name}}</p><dl class="import-preview"><dt>主题</dt><dd>{{{system:'跟随系统',light:'浅色',dark:'深色'}[preview.value.appearance]}}</dd><dt>列表密度</dt><dd>{{preview.value.display.density==='compact'?'紧凑':'标准'}}</dd><dt>每批加载</dt><dd>{{preview.value.display.limit===null?'服务默认':preview.value.display.limit+' 条'}}</dd><dt>时间格式</dt><dd>{{preview.value.display.time==='date'?'日期＋时刻':'时刻'}}</dd><dt>导航</dt><dd>{{preview.value.display.rail?'收起':'展开'}}</dd></dl></template>
   <p class="transfer-note">确认后仅更新当前浏览器，不会向手机写入配置。</p><p v-if="error" role="alert" class="transfer-error">{{error}}</p>
   <template #footer><div class="transfer-actions"><n-button :disabled="busy" @click="preview=null">取消</n-button><n-button type="primary" :disabled="blocked" :loading="busy" @click="confirmImport">确认导入</n-button></div></template>
  </n-modal>
 </section>
</template>
<style scoped>.panel-preferences-transfer h3{font-size:14px;margin:0 0 14px}.transfer-actions{display:flex;flex-wrap:wrap;gap:10px}.transfer-note{font-size:12px;color:var(--muted);line-height:1.7}.transfer-error{color:var(--red);font-size:12px;overflow-wrap:anywhere}.import-preview{display:grid;grid-template-columns:90px 1fr;gap:10px;font-size:12px}.import-preview dt{color:var(--muted)}.import-preview dd{margin:0}</style>
