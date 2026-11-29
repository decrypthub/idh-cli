import { defineComponent, h, ref, watch, onBeforeUnmount, type PropType } from 'vue';
import { getArtifactHistory, getCachedArtifact, type ArtifactHistory, type LedgerTask, type LedgerArtifact } from '../api';
import { fmtSize } from '../capview';

/** PC observations only. No historical row can build a new phone resource URL. */
export default defineComponent({
  name: 'ArtifactLedger',
  props: {
    deviceId: { type: String, required: true }, bundleId: { type: String, required: true },
    generation: { type: String, default: '' }, pid: { type: Number, default: 0 },
    ownershipKey: { type: String, default: '' }, refreshToken: { type: Object as PropType<object>, default: undefined },
  },
  setup(props) {
    const history = ref<ArtifactHistory | null>(null), error = ref(''), notice = ref('');
    const loading = ref(false), downloading = ref('');
    let active = true, epoch = 0, request = 0, controller: AbortController | null = null, downloadController: AbortController | null = null;
    const key = () => JSON.stringify([props.deviceId, props.bundleId, props.ownershipKey]);
    const errorText = (cause: unknown) => {
      const detail = cause instanceof Error ? cause.message : '读取 PC 台账失败';
      const labels: Record<string, string> = {
        artifact_index_corrupt: 'PC 台账索引损坏；原始索引未覆盖，不会从文件名猜测来源',
        artifact_index_busy: '另一 CLI 正在写入 PC 台账，请稍后刷新',
        artifact_cache_missing: '本机副本已缺失；不会改为下载另一进程的资源',
        artifact_cache_corrupt: '本机副本校验失败；原字节保留，已阻止下载',
        artifact_not_cached: '未缓存此产物（例如超出预算）；不能恢复历史手机源',
      };
      return labels[detail] ? `${labels[detail]}（${detail}）` : detail;
    };
    async function refresh() {
      if (!active || !props.deviceId || !props.bundleId) return;
      controller?.abort(); const own = new AbortController(); controller = own;
      const id = ++request, target = key(), ownEpoch = epoch;
      loading.value = true; error.value = '';
      const current = () => active && ownEpoch === epoch && target === key() && id === request;
      try {
        const reply = await getArtifactHistory(props.bundleId, props.deviceId, own.signal);
        if (!current()) return;
        if (reply?.origin !== 'pc-observed-receipts' || reply.phoneStateAuthoritative !== false
          || !Array.isArray(reply.tasks) || !Array.isArray(reply.artifacts))
          throw Error('PC 台账响应不完整，未使用为手机状态。');
        history.value = reply;
      } catch (cause) {
        if (current()) error.value = errorText(cause);
      } finally { if (current()) { loading.value = false; controller = null; } }
    }
    function reset() {
      epoch++; request++; controller?.abort(); downloadController?.abort();
      controller = downloadController = null; history.value = null; loading.value = false;
      error.value = notice.value = downloading.value = ''; void refresh();
    }
    async function download(artifact: LedgerArtifact) {
      if (!active || downloading.value || !artifact.cacheAvailable || !history.value?.artifacts.includes(artifact)) return;
      const target = key(), ownEpoch = epoch, own = new AbortController(); downloadController = own;
      const bundle = props.bundleId, device = props.deviceId;
      downloading.value = artifact.id; error.value = ''; notice.value = '';
      const current = () => active && ownEpoch === epoch && target === key() && downloadController === own;
      try {
        const blob = await getCachedArtifact(bundle, device, artifact, own.signal);
        if (!current()) return;
        const url = URL.createObjectURL(blob), anchor = document.createElement('a');
        anchor.href = url; anchor.download = artifact.filename;
        document.body.appendChild(anchor); anchor.click(); anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        notice.value = '已校验并交给浏览器保存；不代表已确认磁盘保存。';
      } catch (cause) {
        if (current()) error.value = errorText(cause);
      } finally { if (current()) { downloading.value = ''; downloadController = null; if (!error.value) void refresh(); } }
    }
    function cancelDownload() {
      downloadController?.abort(new DOMException('已取消本机下载；手机任务不受影响。', 'AbortError'));
    }
    function sourceLabel(task: LedgerTask) {
      if (!props.generation) return '手机来源未确认；仅可取回已校验本机副本';
      return task.source.processGeneration === props.generation && task.source.pid === props.pid
        && task.source.ownershipKey === props.ownershipKey ? '与当前进程匹配（状态以上方实时回执为准）' : '原进程已失效；不会请求另一进程资源';
    }
    const stateLabel = (task: LedgerTask) => ({ idle: '设备空闲', running: '运行中 · 上次回执', done: '已完成 · 上次回执',
      failed: '失败', unconfirmed: '未确认（刷新上方设备状态，不代表已取消）' })[task.state];
    const at = (value: number) => new Date(value * 1000).toLocaleString();
    watch(() => [props.deviceId, props.bundleId, props.ownershipKey], reset, { immediate: true, flush: 'sync' });
    watch(() => props.refreshToken, () => { void refresh(); });
    const poll = window.setInterval(() => { if (!controller) void refresh(); }, 3000);
    onBeforeUnmount(() => { active = false; epoch++; controller?.abort(); downloadController?.abort(); window.clearInterval(poll); });
    return { history, error, notice, loading, downloading, refresh, download, cancelDownload, sourceLabel, stateLabel, at };
  },
  render() {
    const button = (label: string, action: () => void, disabled = false) => h('button', {
      type: 'button', class: 'compact-action', disabled, onClick: action,
    }, label);
    return h('section', { class: 'dump-card artifact-ledger', 'aria-label': '任务与产物台账' }, [
      h('div', { class: 'dump-card-head' }, [h('h3', '任务与产物台账'), h('div', [
        this.downloading ? button('取消本机下载', this.cancelDownload) : null,
        button(this.loading ? '读取中…' : '刷新台账', this.refresh, this.loading),
      ])]),
      this.error ? h('p', { role: 'alert', class: 'set-status' }, this.error) : null,
      this.notice ? h('p', { role: 'status', class: 'set-status' }, this.notice) : null,
      this.history?.warning ? h('p', { role: 'alert', class: 'set-status' }, `台账未完整写入：${this.history.warning}`) : null,
      this.history && !this.history.tasks.length && !this.history.artifacts.length ? h('p', { class: 'artifact-ledger-note' }, '暂无该设备和应用的真实任务回执或已下载产物。') : null,
      h('div', { role: 'list', class: 'artifact-ledger-tasks' }, this.history?.tasks.map(task => h('article', { key: task.id, role: 'listitem', class: 'artifact-ledger-task' }, [
        h('div', { class: 'artifact-ledger-title' }, [h('strong', task.mode === 'ipa' ? 'IPA' : task.mode === 'image' ? '镜像导出' : '主二进制'),
          h('span', { role: 'status' }, `${this.stateLabel(task)}${task.progress != null ? ` · ${task.progress}%` : ''}`)]),
        h('p', { class: 'artifact-ledger-note' }, `观察于 ${this.at(task.observedAt)}`),
        task.stage ? h('p', { class: 'artifact-ledger-note' }, task.stage) : null,
        task.error ? h('p', { class: 'set-status' }, task.error) : null,
        h('details', { class: 'artifact-ledger-note' }, [h('summary', '来源'),
          h('p', `原始来源 ${task.source.deviceId} · PID ${task.source.pid} · G ${task.source.processGeneration}`),
          h('p', this.sourceLabel(task)),
          Object.keys(task.ready).length ? h('p', '设备状态已报告文件；原生未提供文件任务 ID，不与下方文件推定关联。') : null,
        ]),
      ]))),
      this.history?.artifacts.length ? h('h4', { class: 'artifact-ledger-note' }, '已验证文件') : null,
      ...(this.history?.artifacts.map(artifact => h('div', { key: artifact.id, class: 'artifact-ledger-file' }, [
          h('div', { style: 'min-width:0;flex:1' }, [h('div', { class: 'mono artifact-ledger-filename' }, artifact.filename),
            h('div', { class: 'artifact-ledger-note' }, `${fmtSize(artifact.bytes)} · ${this.at(artifact.downloadedAt)}`),
            !artifact.cacheAvailable ? h('div', { class: 'artifact-ledger-note' }, '本机副本不可用') : null,
            h('details', { class: 'artifact-ledger-note' }, [h('summary', '详情'),
              h('p', `原始来源 ${artifact.source.deviceId} · PID ${artifact.source.pid} · G ${artifact.source.processGeneration}；无已证实任务关联`),
              h('p', `原始字节 · SHA-256 ${artifact.sha256}`),
              h('p', artifact.cacheAvailable ? '本机副本：写入时校验，下载时重验 SHA-256' : `本机副本不可用：${artifact.cacheState === 'cached' ? artifact.cacheAvailability : artifact.cacheState}`),
            ])]),
          button(this.downloading === artifact.id ? '校验下载中…' : '下载本机副本', () => { void this.download(artifact); }, !artifact.cacheAvailable || !!this.downloading),
      ])) || []),
      this.history ? h('details', { class: 'artifact-ledger-note' }, [h('summary', '来源与存储'),
        h('p', 'PC 回执索引，不是手机任务真源。仅收到匹配设备 / App / G / PID 的真实文件后登记；历史项只下载本机副本。已知 USB 按设备标识归属，LAN 仅识别连接，不推断物理设备。'),
        h('p', `索引：${this.history.indexPath}`), h('p', `缓存：${this.history.cachePath}`),
        h('p', `最多 ${this.history.budget.maxTasks} 个任务 / ${this.history.budget.maxArtifacts} 个产物；缓存 ${fmtSize(this.history.budget.maxCacheBytes)}，单件 ${fmtSize(this.history.budget.maxArtifactBytes)}。超预算不自动删除原始产物；索引损坏拒绝覆盖。取消下载或切换目标不等于取消手机任务。`),
      ]) : null,
    ]);
  },
});
