import type { CapturePolicy } from './api';

export function copyPolicy(p: CapturePolicy): CapturePolicy {
  return { schemaVersion: 1, groups: { ...p.groups }, digests: { ...p.digests } };
}
export function policyChanges(base: CapturePolicy | null, draft: CapturePolicy | null) {
  if (!base || !draft) return [];
  const result: Array<{ section: 'groups' | 'digests'; key: string; before: boolean; after: boolean }> = [];
  for (const section of ['groups', 'digests'] as const)
    for (const key of Object.keys(draft[section]))
      if (draft[section][key] !== base[section][key])
        result.push({ section, key, before: base[section][key], after: draft[section][key] });
  return result;
}
export function mergeDraft(base: CapturePolicy, draft: CapturePolicy, current: CapturePolicy): CapturePolicy {
  const merged = copyPolicy(current);
  for (const change of policyChanges(base, draft)) merged[change.section][change.key] = change.after;
  return merged;
}
export interface CaptureDraft { revision: string; base: CapturePolicy; policy: CapturePolicy }
const drafts = new Map<string, CaptureDraft>();
export function captureScope(device: string, bundle: string) { return `${device}\0${bundle}`; }
export function rememberCaptureDraft(scope: string, draft: CaptureDraft | null) {
  if (!draft) { drafts.delete(scope); return; }
  if (!drafts.has(scope) && drafts.size >= 32) drafts.delete(drafts.keys().next().value!);
  drafts.set(scope, { revision: draft.revision, base: copyPolicy(draft.base), policy: copyPolicy(draft.policy) });
}
export function readCaptureDraft(scope: string): CaptureDraft | undefined {
  const value = drafts.get(scope);
  return value ? { revision: value.revision, base: copyPolicy(value.base), policy: copyPolicy(value.policy) } : undefined;
}
