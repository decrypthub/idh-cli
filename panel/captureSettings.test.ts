import test from 'node:test';
import assert from 'node:assert/strict';
import { copyPolicy, policyChanges, mergeDraft, captureScope, rememberCaptureDraft, readCaptureDraft } from './src/captureSettings.ts';
const original = () => ({ schemaVersion: 1 as const, groups: { DIGEST: true, NETWORK: true }, digests: { MD5: true, SHA256: true } });

test('parent toggles preserve second-level choices', () => {
  const policy = original(); policy.digests.MD5 = false; policy.groups.DIGEST = false;
  policy.groups.DIGEST = true;
  assert.equal(policy.digests.MD5, false); assert.equal(policy.digests.SHA256, true);
});
test('clones and dirty calculations do not depend on JSON property order', () => {
  const base = original(), draft = copyPolicy(base);
  draft.digests.MD5 = false;
  assert.equal(base.digests.MD5, true);
  assert.deepEqual(policyChanges(base, draft), [{ section: 'digests', key: 'MD5', before: true, after: false }]);
  assert.equal(policyChanges(base, copyPolicy(base)).length, 0);
});
test('explicit conflict merge preserves other client changes', () => {
  const base = original(), draft = copyPolicy(base), current = copyPolicy(base);
  draft.digests.MD5 = false; current.groups.NETWORK = false;
  const merged = mergeDraft(base, draft, current);
  assert.equal(merged.digests.MD5, false); assert.equal(merged.groups.NETWORK, false);
  assert.equal(current.digests.MD5, true);
});
test('unsaved drafts survive navigation without crossing devices or sharing mutable objects', () => {
  const a = captureScope('device-a', 'com.fixture'), b = captureScope('device-b', 'com.fixture');
  rememberCaptureDraft(a, { revision: 'r1', base: original(), policy: original() });
  assert.equal(readCaptureDraft(b), undefined);
  const copy = readCaptureDraft(a)!; copy.policy.digests.MD5 = false;
  assert.equal(readCaptureDraft(a)!.policy.digests.MD5, true);
  rememberCaptureDraft(a, null); assert.equal(readCaptureDraft(a), undefined);
});
