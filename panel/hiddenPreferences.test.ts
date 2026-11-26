import test from 'node:test';
import assert from 'node:assert/strict';
import { HiddenPreferences, hiddenStorageKey, legacyHiddenKey } from './src/hiddenPreferences.ts';
import { hiddenRuleLabel, recordVisible } from './src/observations.ts';
function fixture() {
  const values = new Map<string, string>(); let readError = false, writeError = false;
  const storage = { getItem(key: string) { if (readError) throw Error('denied'); return values.get(key) ?? null; },
    setItem(key: string, value: string) { if (writeError) throw Error('quota'); values.set(key, value); } };
  return { values, prefs: new HiddenPreferences(() => storage), readError: (v: boolean) => { readError = v; }, writeError: (v: boolean) => { writeError = v; } };
}
test('same App on different devices and another App have independent rules', () => {
  const f = fixture(); f.prefs.load('a', 'com.app'); f.prefs.save('a', 'com.app', ['algo:digest:MD5']);
  assert.deepEqual(f.prefs.load('b', 'com.app').keys, []); assert.deepEqual(f.prefs.load('a', 'com.other').keys, []);
  assert.deepEqual(f.prefs.load('a', 'com.app').keys, ['algo:digest:MD5']);
});
test('legacy rules are offered but never assigned to a device without explicit adoption', () => {
  const f = fixture(), old = JSON.stringify(['algo:digest:MD5']); f.values.set(legacyHiddenKey('com.app'), old);
  const a = f.prefs.load('a', 'com.app'); assert.deepEqual(a.keys, []); assert.deepEqual(a.legacyKeys, ['algo:digest:MD5']);
  f.prefs.save('a', 'com.app', a.legacyKeys); assert.deepEqual(f.prefs.load('a', 'com.app').keys, ['algo:digest:MD5']);
  assert.deepEqual(f.prefs.load('b', 'com.app').keys, []); assert.equal(f.values.get(legacyHiddenKey('com.app')), old);
});
test('explicit empty v2 reset suppresses legacy resurrection and preserves the old bytes', () => {
  const f = fixture(); f.values.set(legacyHiddenKey('com.app'), '["old"]'); f.prefs.load('a', 'com.app');
  f.prefs.save('a', 'com.app', [], true); const again = f.prefs.load('a', 'com.app');
  assert.deepEqual(again.keys, []); assert.deepEqual(again.legacyKeys, []); assert.equal(f.values.get(legacyHiddenKey('com.app')), '["old"]');
  assert.deepEqual(JSON.parse(f.values.get(hiddenStorageKey('a', 'com.app'))!).keys, []);
});
test('failed persistence is reported and retained only in that target session until retry', () => {
  const f = fixture(); f.prefs.load('a', 'com.app'); f.writeError(true);
  assert.equal(f.prefs.save('a', 'com.app', ['hidden']).saveFailed, true);
  assert.deepEqual(f.prefs.load('b', 'com.app').keys, []); assert.deepEqual(f.prefs.load('a', 'com.app').keys, ['hidden']);
  assert.equal(f.values.has(hiddenStorageKey('a', 'com.app')), false);
  f.writeError(false); assert.equal(f.prefs.save('a', 'com.app', ['hidden']).saveFailed, false);
  assert.deepEqual(f.prefs.load('a', 'com.app').keys, ['hidden']);
});
test('read failure cannot overwrite unread rules; explicit corrupt reset preserves recovery bytes', () => {
  const f = fixture(), key = hiddenStorageKey('a', 'com.app'); f.values.set(key, '{broken');
  assert.equal(f.prefs.load('a', 'com.app').readFailed, true); f.prefs.save('a', 'com.app', ['new']); assert.equal(f.values.get(key), '{broken');
  assert.equal(f.prefs.save('a', 'com.app', [], true).readFailed, false); assert.equal(f.values.get(key + '.recovery'), '{broken');
  f.readError(true); assert.equal(f.prefs.load('b', 'com.app').readFailed, true);
  assert.equal(f.prefs.save('b', 'com.app', [], true).readFailed, true);
});
test('dirty local rules do not silently overwrite another window and can explicitly reload', () => {
  const f = fixture(); f.prefs.load('a', 'com.app'); f.writeError(true); f.prefs.save('a', 'com.app', ['local']); f.writeError(false);
  f.values.set(hiddenStorageKey('a', 'com.app'), JSON.stringify({ schemaVersion: 2, deviceId: 'a', bundleId: 'com.app', keys: ['remote'] }));
  assert.equal(f.prefs.externalChange('a', 'com.app').externalChanged, true); f.prefs.save('a', 'com.app', ['local']);
  assert.deepEqual(JSON.parse(f.values.get(hiddenStorageKey('a', 'com.app'))!).keys, ['remote']);
  assert.deepEqual(f.prefs.load('a', 'com.app', true).keys, ['remote']);
});
test('stale rules remain identifiable/restorable and returned arrays cannot mutate cached state', () => {
  const f = fixture(); f.prefs.load('a', 'com.app'); const saved = f.prefs.save('a', 'com.app', ['["system","legacy-stat"]']); saved.keys.push('unexpected');
  assert.deepEqual(f.prefs.load('a', 'com.app').keys, ['["system","legacy-stat"]']); assert.equal(hiddenRuleLabel('["system","legacy-stat"]'), 'legacy-stat');
  assert.equal(hiddenRuleLabel('unknown-key'), 'unknown-key');
});
test('display hiding never changes the record or its original bytes', () => {
  const c = { seq: 1, timeMs: 1, category: 2, kind: 'crypto', algorithm: 'MD5', inputHex: 'ff', outputHex: '0011' };
  const before = JSON.stringify(c); assert.equal(recordVisible(c, new Set(['algo:digest:MD5'])), false); assert.equal(recordVisible(c, new Set()), true);
  assert.equal(JSON.stringify(c), before);
});

test('USB ownership offers old connection rules explicitly, preserves bytes, and empty reset prevents resurrection', () => {
  const f = fixture(), old = hiddenStorageKey('connection-a', 'com.app');
  f.values.set(old, JSON.stringify({ schemaVersion: 2, deviceId: 'connection-a', bundleId: 'com.app', keys: ['MD5'] }));
  assert.deepEqual(f.prefs.load('usb:one', 'com.app').keys, []);
  const offer = f.prefs.connectionOffer('usb:one', 'com.app', 'connection-a');
  assert.deepEqual(offer.keys, ['MD5']); const raw = f.values.get(old);
  f.prefs.save('usb:one', 'com.app', offer.keys);
  assert.deepEqual(f.prefs.load('usb:one', 'com.app').keys, ['MD5']); assert.equal(f.values.get(old), raw);
  assert.deepEqual(f.prefs.connectionOffer('usb:one', 'com.app', 'connection-a').keys, []);
  f.prefs.save('usb:one', 'com.app', [], true);
  assert.deepEqual(f.prefs.connectionOffer('usb:one', 'com.app', 'connection-a').keys, []);
  assert.deepEqual(f.prefs.load('usb:other', 'com.app').keys, []);
});
test('unread old connection rules are never silently copied and target draft failure is isolated', () => {
  const f = fixture(); f.values.set(hiddenStorageKey('connection-a', 'com.app'), '{broken');
  assert.equal(f.prefs.connectionOffer('usb:one', 'com.app', 'connection-a').readFailed, true);
  assert.deepEqual(f.prefs.connectionOffer('connection-a', 'com.app', 'connection-a').keys, []);
  f.prefs.load('usb:one', 'com.app'); f.writeError(true); f.prefs.save('usb:one', 'com.app', ['draft']);
  assert.deepEqual(f.prefs.connectionOffer('usb:one', 'com.app', 'connection-a').keys, []);
});
