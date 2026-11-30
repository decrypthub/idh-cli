<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { downloadWorkspaceJson, getWorkspaceBackup, getHostDiagnostics, parseWorkspaceBackup, restoreWorkspace, type WorkspaceBackup, type HostDiagnostic } from '../hostWorkspace';
const input = ref<HTMLInputElement|null>(null), busy = ref(false), checking = ref(false);
const error = ref(''), notice = ref(''), diagnosticsError = ref(''), report = ref<HostDiagnostic|null>(null);
const preview = ref<{name:string; document:WorkspaceBackup; revision:string}|null>(null);
const blocked = ref(false), reloadNeeded = ref(false);
let disposed = false;
const requests = new Set<AbortController>();
onBeforeUnmount(() => { disposed = true; for (const request of requests) request.abort(); requests.clear(); });
async function withRequest<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const request = new AbortController(); requests.add(request);
  try { return await action(request.signal); } finally { requests.delete(request); }
}
async function checkConnections() {
  if (checking.value) return;
  checking.value = true; diagnosticsError.value = '';
  try { const value = await withRequest(getHostDiagnostics); if (!disposed) report.value = value; }
  catch (e) { if (!disposed) diagnosticsError.value = e instanceof Error ? e.message : '检查连接失败'; }
  finally { if (!disposed) checking.value = false; }
}
async function backup() {
  if (busy.value) return; busy.value = true; error.value = ''; notice.value = '';
  try { const value = parseWorkspaceBackup(await withRequest(getWorkspaceBackup)); if (disposed) return;
    downloadWorkspaceJson(value, 'idh-computer-config.json'); notice.value = '已发起下载，请查看浏览器下载'; }
  catch(e) { if (!disposed) error.value = e instanceof Error ? e.message : '备份失败'; }
  finally { if (!disposed) busy.value = false; }
}
async function selectFile(event: Event) {
  const element = event.target as HTMLInputElement, file = element.files?.[0]; element.value = '';
  if (!file || busy.value) return;
  busy.value = true; error.value = ''; notice.value = ''; blocked.value = false; preview.value = null;
  try {
    if (file.size > 256 * 1024) throw Error('备份超过 256 KiB，未读取');
    const document = parseWorkspaceBackup(JSON.parse(await file.text()));
    if (disposed) return;
    const current = parseWorkspaceBackup(await withRequest(getWorkspaceBackup));
    if (!disposed) preview.value = {name:file.name, document, revision:current.revision};
  } catch(e) { if (!disposed) error.value = e instanceof Error ? e.message : '无法读取备份'; }
  finally { if (!disposed) busy.value = false; }
}
async function confirmRestore() {
  if (!preview.value || busy.value || blocked.value || disposed) return;
  const intent = preview.value; busy.value = true; error.value = '';
  try { const result = await withRequest(signal => restoreWorkspace(intent.document, intent.revision, signal));
    if (disposed) return;
    if (!result.ok || !result.requiresReload) throw Error('恢复结果未确认');
    preview.value = null; reloadNeeded.value = true; notice.value = '电脑配置已恢复；原配置已另存恢复文件。重新加载面板后使用新配置。';
  } catch(e) { if (!disposed) { blocked.value = true; error.value = '恢复未确认，请重新读取配置后核对，未自动重试。' + (e instanceof Error ? `（${e.message}）` : ''); } }
  finally { if (!disposed) busy.value = false; }
}
function reload() { location.reload(); }
onMounted(checkConnections);
</script>
<template>
  <div class="host-workspace-panel">
    <section aria-labelledby="computer-backup-title">
      <h3 id="computer-backup-title">电脑配置</h3>
      <p class="scope-note">设备连接与 CLI 策略；不包含手机配置、采集记录和产物文件。</p>
      <div class="host-actions">
        <n-button size="small" secondary :disabled="busy" @click="backup">备份电脑配置</n-button>
        <n-button size="small" secondary :disabled="busy || reloadNeeded" @click="input?.click()">恢复电脑配置…</n-button>
        <n-button v-if="reloadNeeded" size="small" type="primary" @click="reload">重新加载面板</n-button>
      </div>
      <input ref="input" class="sr-only" type="file" accept=".json,application/json" aria-label="选择电脑配置备份" :disabled="busy" @change="selectFile" />
      <p v-if="notice" role="status">{{notice}}</p><p v-if="error && !preview" role="alert" class="host-error">{{error}}</p>
    </section>
    <section aria-labelledby="connection-diagnostics-title">
      <div class="host-heading"><h3 id="connection-diagnostics-title">连接诊断</h3><n-button size="small" :loading="checking" @click="checkConnections">检查连接</n-button><n-button v-if="report" size="small" text @click="downloadWorkspaceJson(report,'idh-connection-diagnostics.json')">导出诊断</n-button></div>
      <p v-if="report" class="scope-note">CLI {{report.cliVersion}} · MCP 由 {{report.mcpProvider}} 提供 · {{report.deviceProtocol}}</p>
      <p v-if="diagnosticsError" role="alert" class="host-error">{{diagnosticsError}}</p>
      <p v-if="report && !report.devices.length" class="scope-note">尚未保存设备连接。请从顶部“设备”添加手机。</p>
      <ul v-if="report" class="connection-diagnostics-list">
        <li v-for="device in report.devices" :key="device.connectionId"><div class="diagnostic-row"><strong>{{device.label}}</strong><span :class="{'host-error':!device.online || !device.contractMatches}">{{!device.online?'离线':device.contractMatches?'连接正常':'协议不匹配'}}</span></div><p class="scope-note mono">{{device.deviceApi}}</p><p class="scope-note">{{device.transport==='usb'?'USB':'局域网'}}<template v-if="device.online"> · 手机 {{device.productContract?.productVersion || '版本未知'}} · {{device.registeredProcesses ?? '未知'}} 个已登记进程</template><template v-if="device.error"> · {{device.error}}</template></p></li>
      </ul>
    </section>
    <n-modal :show="!!preview" preset="card" title="恢复电脑配置" aria-label="恢复电脑配置" :closable="!busy" :mask-closable="!busy" :close-on-esc="!busy" :style="{width:'min(480px,calc(100vw - 24px))'}" @update:show="!$event && !busy && (preview=null)">
      <template v-if="preview"><p>{{preview.name}}</p><dl class="restore-preview"><dt>设备连接</dt><dd>{{preview.document.connections.endpoints.length}} 个</dd><dt>自动更新</dt><dd>{{preview.document.settings.auto_update?'开启':'关闭'}}</dd><dt>备份 CLI</dt><dd>{{preview.document.cliVersion}}</dd></dl></template>
      <p class="scope-note">确认后替换这台电脑的连接与 CLI 策略，原配置另存恢复文件；不会修改手机。</p><p v-if="error" role="alert" class="host-error">{{error}}</p>
      <template #footer><div class="host-actions"><n-button :disabled="busy" @click="preview=null">取消</n-button><n-button type="primary" :loading="busy" :disabled="blocked" @click="confirmRestore">确认恢复</n-button></div></template>
    </n-modal>
  </div>
</template>
<style scoped>
.host-workspace-panel{max-width:720px;display:flex;flex-direction:column;gap:30px}.host-workspace-panel h3{font-size:14px;margin:0 0 12px}.host-actions,.host-heading{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.host-heading h3{margin:0 auto 0 0}.scope-note{font-size:12px;color:var(--muted);line-height:1.7;overflow-wrap:anywhere}.host-error{color:var(--red);font-size:12px;overflow-wrap:anywhere}.connection-diagnostics-list{list-style:none;margin:12px 0 0;padding:0}.connection-diagnostics-list li{padding:14px 0;border-bottom:1px solid var(--line)}.diagnostic-row{display:flex;justify-content:space-between;gap:12px;font-size:12.5px}.diagnostic-row strong{font-weight:500;overflow-wrap:anywhere}.connection-diagnostics-list p{margin:5px 0 0}.mono{font-family:ui-monospace,Consolas,monospace}.restore-preview{display:grid;grid-template-columns:90px 1fr;gap:10px;font-size:12px}.restore-preview dt{color:var(--muted)}.restore-preview dd{margin:0}
</style>
