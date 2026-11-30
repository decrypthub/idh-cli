<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { NAlert, NModal, NVirtualList } from 'naive-ui';
import { SearchOutline } from '@vicons/ionicons5';
import { store, choosePackage, setAppScope, appStatus, refreshApps, refreshAgentHealth } from '../store';
import { appIconUrl } from '../api';
import { scopeFailureText } from '../appRuntime';
const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{ close: [] }>();
const tab = ref<'user'|'system'|'injected'>('user'), q = ref(''), toastMsg = ref(''), scopeWorking = ref('');
const busy = computed(() => !!scopeWorking.value || store.deviceSelecting || store.scopePending.has(store.selectedDeviceKey));
const tabs = [['injected','已开启'],['user','个人应用'],['system','系统应用']] as const;
let epoch=0;
watch(() => [props.show,store.selectedDeviceKey], () => { epoch++;q.value='';toastMsg.value='';if(props.show)tab.value=store.scope.size?'injected':'user'; }, {immediate:true,flush:'sync'});
onBeforeUnmount(() => { epoch++; });
const apps = computed(() => {
 let list=store.apps;
 if(tab.value==='injected')list=list.filter(a=>store.scope.has(a.bundleId));
 else if(tab.value==='user')list=list.filter(a=>a.kind!=='system');
 else list=list.filter(a=>a.kind==='system');
 const query=q.value.trim().toLowerCase();return query?list.filter(a=>(a.bundleId+' '+(a.name||'')).toLowerCase().includes(query)):list;
});
const emptyText = computed(() => store.appsFailed?'读取失败，保留上次清单':q.value.trim()?'没有匹配的应用':tab.value==='injected'?'当前设备还没有允许注入的应用':'没有应用');
const itemInitial=(name?:string,pkg?:string)=>(name||pkg||'?')[0];
function close(){if(!busy.value)emit('close');}
function pick(pkg:string){if(!props.show||busy.value||!store.apps.some(a=>a.bundleId===pkg))return;choosePackage(pkg);emit('close');}
function scopeDisabled(){return busy.value||!store.selectedDeviceKey||store.devicesLoading||store.appsFailed;}
async function toggleInject(pkg:string,on:boolean){
 const app=store.apps.find(a=>a.bundleId===pkg);if(!props.show||scopeDisabled()||!app||app.historyOnly)return;
 const token=epoch,device=store.selectedDeviceKey;scopeWorking.value=pkg;toastMsg.value='';
 try {await setAppScope(pkg,on);if(token!==epoch||device!==store.selectedDeviceKey)return;toastMsg.value=on?'已允许下次启动时注入':'已关闭允许注入，当前进程不会自动卸载';void refreshApps();void refreshAgentHealth();}
 catch(e){if(token===epoch&&device===store.selectedDeviceKey)toastMsg.value=scopeFailureText(e);}
 finally{scopeWorking.value='';}
}
</script>
<template>
 <n-modal :show="show" preset="card" class="app-modal ui-window" title="选择应用" aria-label="应用" :bordered="false" :style="{width:'min(760px, calc(100vw - 24px))',height:'min(640px, calc(100dvh - 48px))'}" :content-style="{padding:'0',display:'flex',minHeight:'0',overflow:'hidden'}" :closable="!busy" :mask-closable="!busy" :close-on-esc="!busy" @update:show="!$event&&close()">
  <div class="app-picker-simple" :aria-busy="busy">
   <nav class="app-picker-tabs ui-nav" aria-label="应用分类"><n-button v-for="[key,label] in tabs" :key="key" quaternary class="ui-nav-item" :aria-pressed="tab===key" :disabled="busy" :title="key==='injected'?'当前设备已允许下次启动时注入，不等于 Agent 已响应':undefined" @click="tab=key">{{label}}</n-button></nav>
   <section class="app-picker-content">
    <div class="dialog-search"><n-input v-model:value="q" clearable placeholder="搜索名称或包名" :input-props="{'aria-label':'搜索应用'}"><template #prefix><n-icon :component="SearchOutline" /></template></n-input></div>
    <n-alert v-if="toastMsg" :show-icon="false" class="app-picker-message">{{toastMsg}}</n-alert>
    <n-alert v-if="store.appsFailed" type="warning" :show-icon="false" class="app-picker-message">{{store.appsError||'应用清单读取失败，保留上次清单'}}</n-alert>
    <div class="app-list-heading"><span></span><span>允许注入</span></div>
    <n-virtual-list v-if="apps.length" class="app-virtual" :items="apps" :item-size="64" key-field="bundleId"><template #default="{item:a}">
     <div class="app-row"><n-button quaternary class="app-item" :class="{active:a.bundleId===store.chosenPkg}" :aria-pressed="a.bundleId===store.chosenPkg" :title="a.name||a.bundleId" :disabled="busy" @click="pick(a.bundleId)">
      <span class="app-face"><span class="app-dialog-letter">{{itemInitial(a.name,a.bundleId)}}</span><img v-if="!a.historyOnly" :src="appIconUrl(a.bundleId)" alt="" loading="lazy" @error="($event.target as HTMLElement).style.display='none'" /></span><span class="app-copy"><span class="app-name">{{a.name||a.bundleId}}</span><span v-if="a.name&&a.name!==a.bundleId" class="app-pkg">{{a.bundleId}}</span></span><span class="app-state">{{appStatus(a)}}</span>
     </n-button><n-switch v-if="!a.historyOnly" class="app-inject-sw" size="small" :aria-label="'允许注入 '+(a.name||a.bundleId)" :value="store.scope.has(a.bundleId)" :loading="scopeWorking===a.bundleId" :disabled="scopeDisabled()" title="允许下次启动时注入，不会自动重启应用" @update:value="on=>toggleInject(a.bundleId,!!on)" /></div>
    </template></n-virtual-list><div v-else class="app-empty" :role="store.appsFailed?'alert':'status'">{{store.appsError||emptyText}}</div>
   </section>
  </div>
 </n-modal>
</template>
<style scoped>
.app-picker-simple{display:flex;width:100%;min-height:0;color:var(--ink)}.app-picker-tabs{display:flex;flex-direction:column;width:132px;flex:none;gap:4px;padding:12px 8px;border-right:1px solid var(--line);background:var(--bg)}.app-picker-content{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;overflow:hidden}.app-picker-tabs .n-button :deep(.n-button__content){justify-content:flex-start;width:100%}.dialog-search{padding:16px 18px 10px}.app-list-heading{display:flex;justify-content:space-between;padding:0 22px 6px;color:var(--muted);font-size:12px}.app-virtual{flex:1;min-height:0;padding:0 10px 10px}.app-row{display:flex;align-items:center;gap:14px;min-height:64px;padding-right:14px}.app-item{flex:1;min-width:0;height:64px;padding:8px 10px}.app-item :deep(.n-button__content){display:flex;align-items:center;gap:12px;width:100%;min-width:0}.app-face{width:36px;height:36px;flex:none}.app-face img,.app-dialog-letter{width:36px;height:36px;border-radius:8px}.app-copy{display:flex;flex-direction:column;gap:3px;min-width:0;text-align:left;flex:1}.app-name,.app-pkg{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.app-name{font-size:13px;font-weight:500}.app-pkg{font-size:11px;color:var(--muted)}.app-state{font-size:11px;flex:none;color:var(--muted)}.app-inject-sw{flex:none}.app-picker-message{margin:0 18px 10px}.app-empty{padding:60px 20px;text-align:center;color:var(--muted)}@media(max-width:520px){.app-picker-tabs{width:100px;padding:10px 6px}.app-row{gap:8px;padding-right:8px}.dialog-search{padding-inline:12px}}
</style>
