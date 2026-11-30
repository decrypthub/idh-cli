import test from 'node:test';
import assert from 'node:assert/strict';
import { captureSource, freezeRecords, oldestSequence } from './src/captureSnapshot.ts';

test('paused feed freezes raw data but search still applies to the snapshot', () => {
  const live = [{ seq: 1, operation: 'open' }, { seq: 2, operation: 'read' }];
  const frozen = freezeRecords(live);
  live.push({ seq: 3, operation: 'read' });
  const search = (q: string) => captureSource(live, frozen, null).filter(r => r.operation.includes(q));
  assert.deepEqual(search('read').map(r => r.seq), [2]);
  assert.deepEqual(search('open').map(r => r.seq), [1]);
  assert.deepEqual(captureSource(live, null, null).map(r => r.seq), [1, 2, 3]);
});

test('an empty paused snapshot stays empty when the first event arrives', () => {
  assert.deepEqual(captureSource([{ seq: 1 }], [], null), []);
});

test('historical page overrides paused live snapshot, including an empty page', () => {
  assert.deepEqual(captureSource([{ seq: 10 }], [{ seq: 9 }], []), []);
  assert.deepEqual(captureSource([{ seq: 10 }], [], [{ seq: 1 }]), [{ seq: 1 }]);
});

test('raw page still yields a cursor when local search has zero matches', () => {
  const page = [{ seq: 203 }, { seq: 201 }, { seq: 202 }];
  assert.equal(page.filter(r => r.seq === 1).length, 0);
  assert.equal(oldestSequence(page), 201);
  assert.equal(oldestSequence([]), undefined);
});

test('snapshot records do not change when the live record gets an update', () => {
  const live = [{ seq: 1, operation: 'entry' }];
  const frozen = freezeRecords(live);
  live[0].operation = 'return';
  assert.equal(frozen[0].operation, 'entry');
});
