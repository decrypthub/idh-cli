export interface RuntimeApp { running?: boolean }
export function appRuntimeLabel(app: RuntimeApp | undefined, confirmed: boolean, appsFailed: boolean): string {
  if (confirmed) return 'Agent 已响应';
  if (appsFailed || !app) return '加载状态未确认';
  if (app.running === true) return '进程在运行 · 加载未确认';
  if (app.running === false) return '进程未运行';
  return '加载状态未确认';
}
export function sameTarget(device: string, generation: number, currentDevice: string, currentGeneration: number): boolean {
  return device === currentDevice && generation === currentGeneration;
}

/** A failed readback may follow a successful save: never claim it was not saved. */
export function scopeFailureText(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message === 'unknown_device' || message === 'device_changed') return '设备已变更，请重新选择设备';
  if (message === '请等待当前设备设置完成') return message;
  return '无法确认设备设置，请检查连接后重试';
}

/** Full device deep-links bind before the first request; shorthand links resolve via the list. */
export function initialDeviceId(meta: string, hash: string): string {
  const id = new URLSearchParams(hash.replace(/^#/, '')).get('device') ?? '';
  return /^https?:\/\/[^#]+\/api\/mcp$/.test(id) ? id : meta;
}
export function targetHash(hash: string, key: string, value: string): string {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  if (value) params.set(key, value); else params.delete(key);
  return params.toString() ? '#' + params : '';
}
