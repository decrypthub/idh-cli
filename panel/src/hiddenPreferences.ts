/** Current schema2 display-only rules, owned by an explicit device and App. */
export interface PreferenceStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export interface HiddenState {
  deviceId: string; bundleId: string; keys: string[];
  readFailed: boolean; saveFailed: boolean; externalChanged: boolean;
}
export const hiddenStorageKey = (deviceId: string, bundleId: string) =>
  `idh.panel.hidden-hooks.v2:${encodeURIComponent(deviceId)}:${encodeURIComponent(bundleId)}`;
export function cleanHiddenKeys(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('invalid hidden keys');
  return [...new Set(value.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length < 160))];
}
const empty = (deviceId: string, bundleId: string): HiddenState =>
  ({ deviceId, bundleId, keys: [], readFailed: false, saveFailed: false, externalChanged: false });
const clone = (s: HiddenState): HiddenState => ({ ...s, keys: [...s.keys] });
export class HiddenPreferences {
  private cache = new Map<string, HiddenState>();
  constructor(private storage: () => PreferenceStorage) {}
  load(deviceId: string, bundleId: string, discardUnsaved = false): HiddenState {
    const key = hiddenStorageKey(deviceId, bundleId), cached = this.cache.get(key);
    if (!deviceId || !bundleId) return empty(deviceId, bundleId);
    if (cached?.saveFailed && !discardUnsaved) return clone(cached);
    const state = empty(deviceId, bundleId);
    try {
      const storage = this.storage(), raw = storage.getItem(key);
      if (raw !== null) {
        const value = JSON.parse(raw);
        if (value?.schemaVersion !== 2 || value.deviceId !== deviceId || value.bundleId !== bundleId) throw new Error('invalid hidden target');
        state.keys = cleanHiddenKeys(value.keys);
      }
    } catch {
      state.readFailed = true;
      if (cached) state.keys = [...cached.keys];
    }
    this.cache.set(key, clone(state)); return state;
  }
  save(deviceId: string, bundleId: string, keys: string[], explicitReset = false): HiddenState {
    const key = hiddenStorageKey(deviceId, bundleId);
    const previous = this.cache.get(key) ?? this.load(deviceId, bundleId);
    if (!deviceId || !bundleId) return clone(previous);
    if (previous.readFailed && !explicitReset) return clone(previous);
    if (previous.externalChanged && !explicitReset) return clone(previous);
    const state = { ...empty(deviceId, bundleId), keys: cleanHiddenKeys(keys) };
    try {
      const storage = this.storage();
      if (previous.readFailed && explicitReset) {
        // Preserve readable corrupt bytes before the user's explicit reset; a read error never overwrites them.
        const raw = storage.getItem(key);
        if (raw !== null) storage.setItem(key + '.recovery', raw);
      }
      storage.setItem(key, JSON.stringify({ schemaVersion: 2, deviceId, bundleId, keys: state.keys }));
    } catch { state.saveFailed = true; state.readFailed = previous.readFailed; }
    this.cache.set(key, clone(state)); return state;
  }
  connectionOffer(deviceId: string, bundleId: string, connectionId: string): { keys: string[]; readFailed: boolean } {
    const none = { keys: [] as string[], readFailed: false };
    if (!deviceId || !bundleId || deviceId === connectionId) return none;
    try {
      const storage = this.storage(), key = hiddenStorageKey(deviceId, bundleId);
      // Explicit identity-owned state, even empty, suppresses a current connection offer.
      if (storage.getItem(key) !== null || this.cache.get(key)?.saveFailed) return none;
      const raw = storage.getItem(hiddenStorageKey(connectionId, bundleId));
      if (raw === null) return none;
      const connection = JSON.parse(raw);
      if (connection?.schemaVersion !== 2 || connection.deviceId !== connectionId || connection.bundleId !== bundleId) throw Error('invalid connection owner');
      return { keys: cleanHiddenKeys(connection.keys), readFailed: false };
    } catch { return { keys: [], readFailed: true }; }
  }
  externalChange(deviceId: string, bundleId: string): HiddenState {
    const key = hiddenStorageKey(deviceId, bundleId), state = this.cache.get(key);
    if (state?.saveFailed) { state.externalChanged = true; return clone(state); }
    return this.load(deviceId, bundleId);
  }
}
