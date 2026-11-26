import test from 'node:test';
import assert from 'node:assert/strict';
import { appRuntimeLabel, sameTarget, scopeFailureText } from './src/appRuntime.ts';

test('permission and OS liveness never claim Agent confirmation', () => {
  assert.equal(appRuntimeLabel({ running: false }, false, false), '进程未运行');
  assert.equal(appRuntimeLabel({ running: true }, false, false), '进程在运行 · 加载未确认');
  assert.equal(appRuntimeLabel(undefined, false, false), '加载状态未确认');
  assert.equal(appRuntimeLabel({ running: true }, false, true), '加载状态未确认');
  assert.equal(appRuntimeLabel({ running: true }, true, false), 'Agent 已响应');
});
test('late responses cannot cross devices or a same-app reload generation', () => {
  assert.equal(sameTarget('a', 1, 'b', 1), false);
  assert.equal(sameTarget('a', 1, 'a', 2), false);
  assert.equal(sameTarget('a', 2, 'a', 2), true);
});

test('failed saves/readbacks report uncertainty rather than falsely promising no change', () => {
  assert.equal(scopeFailureText(new TypeError('Failed to fetch')), '无法确认设备设置，请检查连接后重试');
  assert.equal(scopeFailureText(new Error('unknown_device')), '设备已变更，请重新选择设备');
  assert.equal(scopeFailureText(null), '无法确认设备设置，请检查连接后重试');
});
