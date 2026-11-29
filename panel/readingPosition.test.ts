import test from 'node:test';
import assert from 'node:assert/strict';
import { rememberReadingPosition, restoredReadingTop } from './src/readingPosition.ts';

test('reading anchor identifies the first partly visible record, not its mutable array index', () => {
  const anchor = rememberReadingPosition(600, 100, 400, [
    { seq: 12, top: 20, bottom: 70 }, { seq: 11, top: 70, bottom: 120 }, { seq: 10, top: 120, bottom: 170 },
  ]);
  assert.deepEqual(anchor, { seq: 11, offset: -30, scrollTop: 600, atTop: false, rowHeight: 50 });
  // Three newer records or a wider/narrower layout move the anchor, but not the intended visible offset.
  assert.equal(restoredReadingTop(anchor, 600, 100, 220), 750);
});

test('top readers remain at latest; empty or evicted anchors have an explicit bounded fallback', () => {
  const top = rememberReadingPosition(0, 100, 400, [{ seq: 11, top: 100, bottom: 150 }]);
  assert.equal(restoredReadingTop(top, 200, 100, 300), 0);
  const empty = rememberReadingPosition(500, 100, 400, []);
  assert.deepEqual(empty, { seq: null, offset: 0, scrollTop: 500, atTop: false });
  assert.equal(restoredReadingTop(empty, 900, 100), 500);
  const gone = { seq: 11, offset: -20, scrollTop: 500, atTop: false };
  assert.equal(restoredReadingTop(gone, 900, 100), 500);
  assert.equal(restoredReadingTop(gone, 0, 100, 0), 0);
});

test('invalid row geometry and sequence values cannot become a restored record identity', () => {
  const p = rememberReadingPosition(-1, 0, 100, [{ seq: 0, top: 0, bottom: 50 }, { seq: 1, top: NaN, bottom: 50 }, { seq: 2, top: 20, bottom: 10 }]);
  assert.equal(p.seq, null); assert.equal(p.scrollTop, 0);
  assert.equal(rememberReadingPosition(NaN, 0, 100, []).scrollTop, 0);
});

test('shrinking rows preserves the same partly visible record, with a minimal visible fragment', () => {
  const anchor = { seq: 11, offset: -60, scrollTop: 900, atTop: false, rowHeight: 70 };
  const top = restoredReadingTop(anchor, 900, 100, 150, 46);
  assert.ok(Math.abs((900 + 150 - 100 - top) - (-60 * 46 / 70)) < .001);
  assert.ok(150 - (top - 900) + 46 > 100);
  const barelyVisible = { ...anchor, offset: -69.9 };
  assert.equal(restoredReadingTop(barelyVisible, 900, 100, 150, 46), 994);
});
