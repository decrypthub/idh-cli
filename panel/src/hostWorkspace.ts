import { api } from './api';

export interface WorkspaceBackup {
  format: 'idh.host-workspace/1'; createdAt: string; cliVersion: string; revision: string;
  connections: { version: 2; endpoints: Array<{url: string; kind?: string; usb?: string; label?: string}>; selected?: string };
  settings: { auto_update: boolean; [key: string]: unknown };
}
export interface ConnectionDiagnostic {
  connectionId: string; label: string; deviceApi: string; transport: string;
  online: boolean; contractMatches?: boolean; error?: string;
  registeredProcesses?: number; productContract?: { productVersion?: string; deviceApiVersion?: number };
}
export interface HostDiagnostic {
  ok: boolean; cliVersion: string; mcpProvider: string; deviceProtocol: string;
  checkedAt: string; devices: ConnectionDiagnostic[];
}
export function parseWorkspaceBackup(value: unknown): WorkspaceBackup {
  if (!value || typeof value !== 'object') throw Error('不是电脑配置备份');
  const v = value as WorkspaceBackup;
  if (v.format !== 'idh.host-workspace/1' || typeof v.revision !== 'string' || !/^[a-f0-9]{64}$/.test(v.revision)
    || typeof v.createdAt !== 'string' || !Number.isFinite(Date.parse(v.createdAt)) || typeof v.cliVersion !== 'string'
    || !v.connections || v.connections.version !== 2 || !Array.isArray(v.connections.endpoints)
    || v.connections.endpoints.length > 256 || !v.settings || typeof v.settings.auto_update !== 'boolean')
    throw Error('电脑配置备份格式不正确，未修改任何设置');
  for (const item of v.connections.endpoints) {
    if (!item || typeof item !== 'object' || typeof item.url !== 'string') throw Error('备份中的设备连接不正确');
  }
  return v;
}
export const getWorkspaceBackup = (signal?: AbortSignal) =>
  api<WorkspaceBackup>('/api/host-workspace/backup', { signal }, 8000, '');
export const getHostDiagnostics = (signal?: AbortSignal) =>
  api<HostDiagnostic>('/api/host-workspace/diagnostics', { signal }, 30000, '');
export const restoreWorkspace = (document: WorkspaceBackup, expectedRevision: string, signal?: AbortSignal) =>
  api<{ok: boolean; revision: string; recoveryFile: string; requiresReload: boolean}>(
    '/api/host-workspace/restore', { method: 'POST', headers: {'content-type':'application/json'},
      body: JSON.stringify({document, expectedRevision, confirmed: true}), signal }, 10000, '');

export function downloadWorkspaceJson(value: unknown, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], {type:'application/json'}));
  const link = document.createElement('a'); link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
