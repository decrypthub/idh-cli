import { getAgentHealth, relaunchApp, stopApp, type AppControlReply } from './api.ts';
export interface AppControlTarget { deviceId: string; bundleId: string; appName: string; deviceLabel: string }
export interface AppControlIntent extends AppControlTarget { action: 'stop' | 'restart'; processGenerations: string[] }
export async function prepareAppControl(target: AppControlTarget, action: AppControlIntent['action'], current: () => boolean): Promise<AppControlIntent> {
  if (!target.deviceId || !target.bundleId) throw Error('请先选择设备和应用');
  const health = await getAgentHealth(target.deviceId);
  if (!current()) throw new DOMException('target_changed', 'AbortError');
  if (health.ok !== true || !Array.isArray(health.apps)) throw Error('未能确认设备当前进程，尚未执行操作');
  const entries = health.apps.filter(app => app.bundleId === target.bundleId);
  if (entries.some(app => !app.processGeneration || !Number.isSafeInteger(app.pid) || (app.pid ?? 0) <= 0)) throw Error('进程身份尚未确认，尚未执行操作');
  const generations = entries.map(app => app.processGeneration!).sort();
  if (new Set(generations).size !== generations.length) throw Error('进程身份重复，尚未执行操作');
  // An empty Agent lease set is not evidence that the OS App has exited.
  // The confirmed App-level command is resolved by the device's exact-path
  // process controller; only that controller can decide which OS PIDs exist.
  return { ...target, action, processGenerations: generations };
}
export async function executeAppControl(intent: AppControlIntent, current: () => boolean): Promise<AppControlReply> {
  if (!current()) throw new DOMException('target_changed', 'AbortError');
  const result = intent.action === 'stop'
    ? await stopApp(intent.bundleId, intent.deviceId, [...intent.processGenerations])
    : await relaunchApp(intent.bundleId, intent.deviceId, [...intent.processGenerations]);
  if (result?.ok !== true) throw Error(result?.error || '设备没有确认操作，请核对实际状态');
  return result;
}
