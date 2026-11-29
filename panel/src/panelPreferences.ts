import type { PanelDisplay } from './store';
import type { Appearance } from './appearance';
export interface PanelPreferences { format:'idh.panel.preferences'; schemaVersion:1; appearance:Appearance; display:PanelDisplay }
export interface PreferenceStorage { getItem(key:string):string|null; setItem(key:string,value:string):void; removeItem(key:string):void }
export const preferenceKeys = { appearance:'decrypthub.panel.appearance', display:'idh.panel.display' } as const;
export type PreferenceSnapshot = Record<keyof typeof preferenceKeys,string|null>;
export function parsePanelPreferences(value:unknown):PanelPreferences {
  const object = (v:unknown):v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!object(value) || Object.keys(value).some(k => !['format','schemaVersion','appearance','display'].includes(k)) || value.format !== 'idh.panel.preferences' || value.schemaVersion !== 1) throw Error('不是 IDH 面板偏好文件，未导入');
  if (typeof value.appearance !== 'string' || !['system','light','dark'].includes(value.appearance)) throw Error('主题值无效，未导入');
  const d=value.display;
  if (!object(d) || Object.keys(d).sort().join(',') !== 'density,limit,rail,time' || !(d.limit === null || [100,200,300,500,800].includes(d.limit as number)) || typeof d.time !== 'string' || !['time','date'].includes(d.time) || typeof d.density !== 'string' || !['standard','compact'].includes(d.density) || typeof d.rail !== 'boolean') throw Error('列表偏好字段无效，未导入');
  return {format:'idh.panel.preferences',schemaVersion:1,appearance:value.appearance as Appearance,display:{limit:d.limit as number|null,time:d.time as PanelDisplay['time'],density:d.density as PanelDisplay['density'],rail:d.rail}};
}
export function readPreferenceStorage(storage:PreferenceStorage):PreferenceSnapshot {
  return {appearance:storage.getItem(preferenceKeys.appearance),display:storage.getItem(preferenceKeys.display)};
}
export function persistPanelPreferences(storage:PreferenceStorage, expected:PreferenceSnapshot, input:unknown):PanelPreferences {
  const value=parsePanelPreferences(input),before=readPreferenceStorage(storage);
  if (before.appearance !== expected.appearance || before.display !== expected.display) throw Error('其他窗口已修改偏好，请重新选择文件并预览');
  const next={appearance:value.appearance,display:JSON.stringify(value.display)},written:Array<keyof PreferenceSnapshot>=[];
  try {
    for (const key of ['appearance','display'] as const) { storage.setItem(preferenceKeys[key],next[key]); written.push(key); if (storage.getItem(preferenceKeys[key]) !== next[key]) throw Error('保存后读回不一致'); }
    const final=readPreferenceStorage(storage);
    if (final.appearance !== next.appearance || final.display !== next.display) throw Error('保存期间偏好发生变化，未确认整组保存');
  } catch (cause) {
    let restored=true;
    for (const key of written.reverse()) { try { const current=storage.getItem(preferenceKeys[key]),prior=before[key]; if (current === prior) continue; if (current !== next[key]) { restored=false; continue; } if (prior === null) storage.removeItem(preferenceKeys[key]); else storage.setItem(preferenceKeys[key],prior); if (storage.getItem(preferenceKeys[key]) !== prior) restored=false; } catch { restored=false; } }
    throw Error(restored?'偏好保存失败，已恢复写前值；当前界面未应用':'偏好保存及恢复未全部确认，请重新读取检查，不要直接重试');
  }
  return value;
}
