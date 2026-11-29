<script setup lang="ts">
import {computed,ref,watch,onBeforeUnmount} from 'vue';
import {store,toast} from '../store';
import {getWebKitProbe,setWebKitProbe,type WebKitProbeConfig,type WebKitProbeReply} from '../api';
const props=defineProps<{visible:boolean}>();
const historyOnly=computed(()=>store.apps.some(a=>a.bundleId===store.chosenPkg&&a.historyOnly));
const snapshot=ref<WebKitProbeReply|null>(null),draft=ref<WebKitProbeConfig|null>(null),busy=ref(false),error=ref(''),conflicted=ref(false);
const dirty=computed(()=>!!draft.value&&!!snapshot.value&&JSON.stringify(draft.value)!==JSON.stringify(config(snapshot.value)));
let epoch=0,lastScope='';
const config=(r:WebKitProbeReply):WebKitProbeConfig=>({enabled:r.data.enabled,redact:r.data.redact,allow:[...r.data.allow],deny:[...r.data.deny]});
function message(e:unknown){const code=e instanceof Error?e.message:String(e);return ({not_online:'应用引擎未在线。打开目标应用后重试。',process_generation_required:'有多个在线进程，无法确定任务目标。请先选择明确的进程。',process_changed:'进程已变化，未把任务应用到新进程。请重新读取后检查。',stale_generation:'进程已变化，请重新读取后检查。',device_changed:'设备选择已变化，未执行任务。',invalid_probe_config:'规则须为主机名：每组最多16条、每条253字符以内，不可重复。'} as Record<string,string>)[code]??'任务请求失败，请确认应用在线后重新读取。';}
async function load(discard=false){
 if(!store.chosenPkg||busy.value||historyOnly.value)return;const token=++epoch;busy.value=true;error.value='';
 try{const result=await getWebKitProbe(store.chosenPkg,store.selectedDeviceKey);if(token!==epoch)return;
  if(!discard&&dirty.value&&snapshot.value?.source.processGeneration!==result.source.processGeneration){conflicted.value=true;error.value='进程已变化，任务草稿保留但不会应用。请重新读取当前任务后检查。';return;}
  const keep=!discard&&dirty.value;snapshot.value=result;if(!keep)draft.value=config(result);conflicted.value=false;
 }catch(e){if(token===epoch)error.value=message(e);}finally{if(token===epoch)busy.value=false;}
}
async function apply(stop=false){
 if(!snapshot.value||!draft.value||busy.value||conflicted.value)return;const token=epoch;busy.value=true;error.value='';
 const next=stop?{...config(snapshot.value),enabled:false}:{...draft.value,allow:[...draft.value.allow],deny:[...draft.value.deny]};
 try{const result=await setWebKitProbe(store.chosenPkg,store.selectedDeviceKey,snapshot.value.source.processGeneration,next);if(token!==epoch)return;snapshot.value=result;draft.value=config(result);toast(stop?'本次探针已停止回传':'本次进程探针任务已更新');}
 catch(e){if(token===epoch){error.value=message(e);conflicted.value=e instanceof Error&&['process_changed','stale_generation','pid_reused','device_changed'].includes(e.message);}}finally{if(token===epoch)busy.value=false;}
}
function rules(key:'allow'|'deny',value:string){if(draft.value)draft.value[key]=value.split('\n').map(v=>v.trim()).filter(Boolean);}
watch(()=>[props.visible,store.selectedDeviceKey,store.chosenPkg,historyOnly.value],()=>{
 epoch++;busy.value=false;const scope=store.selectedDeviceKey+'\0'+store.chosenPkg;
 if(scope!==lastScope){lastScope=scope;snapshot.value=null;draft.value=null;error.value='';conflicted.value=false;}
 if(props.visible)void load();
},{immediate:true});
onBeforeUnmount(()=>{epoch++;});
</script>
<template>
<section class="probe-task" aria-label="WebKit 主动探针任务">
 <div class="probe-heading"><h3>WebKit 主动探针</h3><span>{{ historyOnly ? '仅历史入口，不执行任务' : snapshot ? snapshot.data.enabled ? '当前任务运行中' : '当前任务关闭' : '尚未读取任务' }}</span><n-button v-if="!historyOnly" size="small" :loading="busy" @click="load(true)">{{ dirty ? '放弃任务草稿并重新读取' : '重新读取' }}</n-button></div>
 <p v-if="historyOnly" role="status">此应用当前仅有历史记录，不能运行主动探针；已有记录仍可查看、筛选与导出。</p>
 <p>本次进程任务，退出进程即关闭，不保存到应用设置。仅新建 WKWebView 安装脚本；关闭停止回传，移除已有脚本需重建 WebView。仍受网络 / WebKit 采集开关控制。</p>
 <p v-if="error" role="alert" class="probe-error">{{ error }}</p>
 <template v-if="!historyOnly&&draft&&snapshot">
  <div class="probe-controls"><label>启用主动脚本<n-switch v-model:value="draft.enabled" :disabled="busy||conflicted" aria-label="启用 WebKit 主动脚本" /></label><label>敏感请求头脱敏<n-switch v-model:value="draft.redact" :disabled="busy||conflicted" aria-label="WebKit 敏感请求头脱敏" /></label></div>
  <div class="probe-rules"><label>允许域名，每行一条；空表示不限<textarea rows="3" :value="draft.allow.join('\n')" :disabled="busy||conflicted" placeholder="example.com" @input="rules('allow',($event.target as HTMLTextAreaElement).value)" /></label><label>排除域名，每行一条；排除优先<textarea rows="3" :value="draft.deny.join('\n')" :disabled="busy||conflicted" placeholder="private.example.com" @input="rules('deny',($event.target as HTMLTextAreaElement).value)" /></label></div>
  <div class="probe-actions"><small>PID {{ snapshot.source.pid }} · 只作用于已读取的进程代</small><n-button v-if="snapshot.data.enabled" size="small" :disabled="busy||conflicted" @click="apply(true)">停止本次探针</n-button><n-button size="small" type="primary" :disabled="busy||conflicted||!dirty" :loading="busy" @click="apply()">应用到本次进程</n-button></div>
 </template>
</section>
</template>
<style scoped>
.probe-task{flex:none;border-bottom:1px solid var(--line);padding:16px 20px;background:var(--surface);font-size:12px;}
.probe-heading,.probe-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap;}.probe-heading h3{font-size:13px;margin:0;}.probe-heading span,.probe-task p,.probe-actions small{color:var(--muted);}.probe-heading .n-button,.probe-actions small{margin-left:auto;}.probe-task p{max-width:80ch;line-height:1.6;}.probe-task .probe-error{color:var(--text);border-left:3px solid var(--accent);padding-left:10px;}
.probe-controls,.probe-rules{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 24px;margin:12px 0;}.probe-controls label{display:flex;align-items:center;justify-content:space-between;gap:12px;}.probe-rules label{display:flex;flex-direction:column;gap:6px;}.probe-rules textarea{box-sizing:border-box;width:100%;min-width:0;resize:vertical;border:1px solid var(--line);background:var(--bg);color:inherit;border-radius:4px;padding:8px;font:inherit;line-height:1.5;}textarea:focus-visible{outline:2px solid var(--accent);outline-offset:2px;}
@media(max-width:700px){.probe-controls,.probe-rules{grid-template-columns:1fr;}.probe-actions small{margin-left:0;width:100%;}.probe-heading .n-button{margin-left:0;}}
</style>
