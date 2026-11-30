import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Execute the actual production computed/toast expressions. This narrowly tests
// state wording, not DOM pixels or the asynchronous settings implementation.
const source = await readFile(new URL('./src/components/CaptureSettingsPanel.vue', import.meta.url), 'utf8');
const expression = source.match(/^const status = computed\(\(\) => (.*)\);$/m)?.[1];
assert.ok(expression, 'actual production status expression must remain observable');
const status = new Function('loading', 'snapshot', `return (${expression});`);
const toastExpression = source.match(/toast\((result\.status[^\r\n]+)\);/)?.[1];
assert.ok(toastExpression, 'actual production save acknowledgement expression');
const saved = new Function('result', `return (${toastExpression});`);

test('offline means no online engine, not that the OS App is not running', () => {
  const label = status({ value: false }, { value: { status: 'offline' } });
  assert.match(label, /无在线引擎/);
  assert.doesNotMatch(label, /应用未运行/);
  assert.match(saved({ status: 'offline' }), /等待引擎/);
  assert.doesNotMatch(saved({ status: 'offline' }), /下次启动/);
});
test('pending acknowledgement does not claim that every OS process is observed', () => {
  assert.match(status({ value: false }, { value: { status: 'pending' } }), /等待引擎确认/);
  assert.match(saved({ status: 'pending' }), /等待引擎确认/);
});
test('actual engine acknowledgement and empty/loading states remain distinct', () => {
  assert.match(status({ value: false }, { value: { status: 'applied' } }), /引擎.*确认/);
  assert.equal(status({ value: true }, { value: null }), '读取中…');
  assert.equal(status({ value: false }, { value: null }), '');
  assert.equal(saved({ status: 'applied' }), '配置已保存并确认');
});
