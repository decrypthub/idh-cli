import { shallowRef } from 'vue';
import type { AppSettings, CaptureGroup } from './api';
export const settingsSections = ['capture', 'noise', 'spoof', 'logging'] as const;
export type SettingsSection = typeof settingsSections[number];
export const copySettings = (value: AppSettings): AppSettings => JSON.parse(JSON.stringify(value));
export interface SettingsChange { path: string[]; before: unknown; after: unknown }
export function settingsChanges(base: AppSettings | null, draft: AppSettings | null): SettingsChange[] {
  const out: SettingsChange[] = [];
  function visit(a: any, b: any, path: string[]) {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    if (a && b && !Array.isArray(a) && !Array.isArray(b) && typeof a === 'object' && typeof b === 'object') {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) visit(a[key], b[key], [...path, key]);
    } else out.push({ path, before: a, after: b });
  }
  if (base && draft) visit(base, draft, []);
  return out;
}
export function mergeDraft(base: AppSettings, draft: AppSettings, current: AppSettings): AppSettings {
  const result = copySettings(current);
  for (const change of settingsChanges(base, draft)) {
    let object: any = result;
    for (const key of change.path.slice(0, -1)) object = object[key];
    object[change.path.at(-1)!] = JSON.parse(JSON.stringify(change.after));
  }
  return result;
}
const exact = (v: any, keys: string[]) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const text = (v: any, max: number, empty = false) => typeof v === 'string' && (empty || v.length > 0) && !v.includes('\0') && new TextEncoder().encode(v).length <= max;
const strings = (v: any) => Array.isArray(v) && v.length <= 128 && new Set(v).size === v.length && v.every(s => text(s, 1024));
export function validateSettings(value: unknown, catalogue: CaptureGroup[], maxBytes = 24576): AppSettings {
  const v = value as any, fail = (message = '配置必须是当前版本完整 JSON；字段、类型或大小不符合要求。') => { throw new Error(message); };
  if (!exact(v, ['schemaVersion', ...settingsSections]) || v.schemaVersion !== 2 || !exact(v.capture, ['groups']) ||
      !exact(v.capture.groups, catalogue.map(g => g.id))) fail();
  for (const group of catalogue) {
    const selected = v.capture.groups[group.id];
    if (!exact(selected, ['enabled', 'leaves']) || typeof selected.enabled !== 'boolean' || !exact(selected.leaves, group.leaves.map(l => l.id)) ||
        Object.values(selected.leaves).some(f => typeof f !== 'boolean')) fail();
  }
  if (!exact(v.noise, ['crypto', 'sys'])) fail();
  for (const key of ['crypto', 'sys']) if (!exact(v.noise[key], ['enabled', 'patterns']) || typeof v.noise[key].enabled !== 'boolean' || !strings(v.noise[key].patterns)) fail();
  if (!exact(v.spoof, ['jb', 'anti_debug', 'device']) || !exact(v.spoof.jb, ['on', 'paths', 'schemes', 'images']) || typeof v.spoof.jb.on !== 'boolean' ||
      !['paths', 'schemes', 'images'].every(k => strings(v.spoof.jb[k])) || !exact(v.spoof.anti_debug, ['on']) || typeof v.spoof.anti_debug.on !== 'boolean') fail();
  const deviceKeys = ['hw_machine', 'hw_model', 'os_version', 'device_name', 'idfv', 'idfa'];
  if (!exact(v.spoof.device, ['on', ...deviceKeys]) || typeof v.spoof.device.on !== 'boolean' || !deviceKeys.every(k => text(v.spoof.device[k], 256, true))) fail();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (['idfv', 'idfa'].some(k => v.spoof.device[k] && !uuid.test(v.spoof.device[k]))) fail();
  if (!exact(v.logging, ['maxEntries', 'maxFileBytes'])) fail();
  if (!Number.isSafeInteger(v.logging.maxEntries) || v.logging.maxEntries < 1 || v.logging.maxEntries > 20000) fail('日志保留：每类内存事件条数须为1至20000的整数。');
  if (!Number.isSafeInteger(v.logging.maxFileBytes) || v.logging.maxFileBytes < 0 || v.logging.maxFileBytes > 2147483648 || (v.logging.maxFileBytes > 0 && v.logging.maxFileBytes < 4096)) fail('日志保留：单文件上限须为0（不限制）或4096至2147483648字节的整数。');
  if (new TextEncoder().encode(JSON.stringify(v)).length > maxBytes) fail();
  return copySettings(v);
}
export function importSections(current: AppSettings, document: unknown, sections: SettingsSection[], catalogue: CaptureGroup[], maxBytes = 24576): AppSettings {
  const incoming = validateSettings(document, catalogue, maxBytes), result = copySettings(current);
  if (!sections.length || new Set(sections).size !== sections.length || sections.some(s => !settingsSections.includes(s))) throw new Error('请选择需要导入的配置板块。');
  for (const section of sections) (result as any)[section] = incoming[section];
  return validateSettings(result, catalogue, maxBytes);
}
export interface SettingsDraft { revision: string; base: AppSettings; settings: AppSettings; processGenerations: string[] }
export const settingsDraftRevision = shallowRef(0);
const drafts = new Map<string, SettingsDraft>();
export const settingsScope = (device: string, bundle: string) => `${device}\0${bundle}`;
export function rememberSettingsDraft(scope: string, draft: SettingsDraft | null) {
  settingsDraftRevision.value++;
  if (!draft) { drafts.delete(scope); return; }
  if (!drafts.has(scope) && drafts.size >= 32) drafts.delete(drafts.keys().next().value!);
  drafts.set(scope, { revision: draft.revision, base: copySettings(draft.base), settings: copySettings(draft.settings), processGenerations: [...draft.processGenerations] });
}
export function readSettingsDraft(scope: string): SettingsDraft | undefined {
  const d = drafts.get(scope);
  return d ? { revision: d.revision, base: copySettings(d.base), settings: copySettings(d.settings), processGenerations: [...d.processGenerations] } : undefined;
}

export function planSettingsImport(base: AppSettings, current: AppSettings, incoming: unknown, sections: SettingsSection[], catalogue: CaptureGroup[], maxBytes?: number) {
  const settings = importSections(current, incoming, sections, catalogue, maxBytes);
  const changes = settingsChanges(current, settings);
  const localChanges = settingsChanges(base, current);
  const replaced = new Set(changes.map(change => JSON.stringify(change.path)));
  const overwritten = localChanges.filter(change => replaced.has(JSON.stringify(change.path)));
  return { settings, changes, overwritten, retainedDraftCount: localChanges.length - overwritten.length, sections: [...sections] };
}
