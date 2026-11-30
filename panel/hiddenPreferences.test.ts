import test from 'node:test';
import assert from 'node:assert/strict';
import { HiddenPreferences, hiddenStorageKey } from './src/hiddenPreferences.ts';
import * as preferenceModel from './src/hiddenPreferences.ts';
import { hiddenRuleLabel, recordVisible } from './src/observations.ts';
function fixture() {
  const values = new Map<string, string>(), reads: string[] = []; let readError = false, writeError = false;
  const storage = { getItem(key: string) { reads.push(key); if (readError) throw Error('denied'); return values.get(key) ?? null; },
    setItem(key: string, value: string) { if (writeError) throw Error('quota'); values.set(key, value); } };
  return { values, reads, prefs: new HiddenPreferences(() => storage), readError: (v: boolean) => { readError = v; }, writeError: (v: boolean) => { writeError = v; } };
}
test('same App on different devices and another App have independent rules', () => {
  const f = fixture(); f.prefs.load('a', 'com.app'); f.prefs.save('a', 'com.app', ['algo:digest:MD5']);
  assert.deepEqual(f.prefs.load('b', 'com.app').keys, []); assert.deepEqual(f.prefs.load('a', 'com.other').keys, []);
  assert.deepEqual(f.prefs.load('a', 'com.app').keys, ['algo:digest:MD5']);
});
test('v1 storage is never read or offered, even when its bytes are malformed', () => {
  const f = fixture(), key = 'idh.panel.hidden-hooks.v1:com.app'; f.values.set(key, '{unread-v1');
  const a = f.prefs.load('a', 'com.app'); assert.deepEqual(a.keys, []); assert.equal(a.readFailed, false);
  assert.equal('legacyKeys' in a, false); assert.equal('legacyHiddenKey' in preferenceModel, false);
  assert.deepEqual(f.prefs.load('b', 'com.app').keys, []); assert.equal(f.values.get(key), '{unread-v1');
  assert.ok(f.reads.every(read => !read.startsWith('idh.panel.hidden-hooks.v1:')));
});
test('current schema2 empty reset and reload never consult or alter v1 storage', () => {
  const f = fixture(), key = 'idh.panel.hidden-hooks.v1:com.app'; f.values.set(key, '["v1-only"]'); f.prefs.load('a', 'com.app');
  f.prefs.save('a', 'com.app', [], true); const again = f.prefs.load('a', 'com.app');
  assert.deepEqual(again.keys, []); assert.equal(f.values.get(key), '["v1-only"]'); assert.ok(!f.reads.includes(key));
  assert.deepEqual(JSON.parse(f.values.get(hiddenStorageKey('a', 'com.app'))!).keys, []);
});
test('a schema1 document in the current namespace is rejected without conversion or overwrite', () => {
  const f = fixture(), key = hiddenStorageKey('a', 'com.app'), raw = JSON.stringify({schemaVersion:1,deviceId:'a',bundleId:'com.app',keys:['not-current']});
  f.values.set(key, raw); const state = f.prefs.load('a', 'com.app'); assert.equal(state.readFailed, true); assert.deepEqual(state.keys, []);
  assert.equal(f.prefs.save('a', 'com.app', ['new']).readFailed, true); assert.equal(f.values.get(key), raw);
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
  const f = fixture(); f.prefs.load('a', 'com.app'); const saved = f.prefs.save('a', 'com.app', ['["system","owned-stat"]']); saved.keys.push('unexpected');
  assert.deepEqual(f.prefs.load('a', 'com.app').keys, ['["system","owned-stat"]']); assert.equal(hiddenRuleLabel('["system","owned-stat"]'), 'owned-stat');
  assert.equal(hiddenRuleLabel('unknown-key'), 'unknown-key');
});
test('display hiding never changes the record or its original bytes', () => {
  const c = { seq: 1, timeMs: 1, category: 2, kind: 'crypto', algorithm: 'MD5', inputHex: 'ff', outputHex: '0011' };
  const before = JSON.stringify(c); assert.equal(recordVisible(c, new Set(['algo:digest:MD5'])), false); assert.equal(recordVisible(c, new Set()), true);
  assert.equal(JSON.stringify(c), before);
});

test('USB ownership explicitly offers current schema2 connection rules and preserves their bytes', () => {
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
test('unread current connection rules are never silently copied and target draft failure is isolated', () => {
  const f = fixture(); f.values.set(hiddenStorageKey('connection-a', 'com.app'), '{broken');
  assert.equal(f.prefs.connectionOffer('usb:one', 'com.app', 'connection-a').readFailed, true);
  assert.deepEqual(f.prefs.connectionOffer('connection-a', 'com.app', 'connection-a').keys, []);
  f.prefs.load('usb:one', 'com.app'); f.writeError(true); f.prefs.save('usb:one', 'com.app', ['draft']);
  assert.deepEqual(f.prefs.connectionOffer('usb:one', 'com.app', 'connection-a').keys, []);
});
test('current connection offer rejects schema1, a different App, and a different owner', () => {
  for (const document of [{schemaVersion:1,deviceId:'connection-a',bundleId:'com.app',keys:['x']},{schemaVersion:2,deviceId:'other',bundleId:'com.app',keys:['x']},{schemaVersion:2,deviceId:'connection-a',bundleId:'com.other',keys:['x']}]) {
    const f=fixture();f.values.set(hiddenStorageKey('connection-a','com.app'),JSON.stringify(document));
    assert.deepEqual(f.prefs.connectionOffer('usb:one','com.app','connection-a'),{keys:[],readFailed:true});
    assert.deepEqual(f.prefs.load('usb:one','com.app').keys,[]);
  }
});
