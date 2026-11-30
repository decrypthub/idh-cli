import test from 'node:test';
import assert from 'node:assert/strict';
import { isToolRelatedProbe } from './src/toolProbes.ts';
import type { DhEvent } from './src/api';
const event = (changes: Partial<DhEvent>): DhEvent => ({seq:1,timeMs:1,category:6,kind:'network',algorithm:'SOCKET',operation:'connect',detail:'fd=9 127.0.0.1:8088 result=ok',...changes});
test('tool-related grouping is narrow content classification, never address/path substring hiding', () => {
  const original=event({});const snapshot=JSON.stringify(original);
  assert.equal(isToolRelatedProbe(original),true);
  assert.equal(isToolRelatedProbe(event({detail:'fd=9 [::1]:8088 result=ok'})),true);
  for(const value of [event({detail:'fd=9 127.0.0.1:8089 result=ok'}),event({detail:'fd=9 192.168.1.1:8088 result=ok'}),event({operation:'send'}),event({algorithm:'HTTP',detail:'GET http://127.0.0.1:8088/ HTTP/1.1'})])assert.equal(isToolRelatedProbe(value),false);
  assert.equal(isToolRelatedProbe(event({category:5,algorithm:'access',detail:'/var/jb/usr/lib/IOSDecryptHub/config/enabledBundles.plist'})),true);
  for(const detail of ['/Documents/var/jb/usr/lib/IOSDecryptHub/config','/var/jb/usr/lib/IOSDecryptHub/config-other','/var/jb/usr/lib/Other/config'])assert.equal(isToolRelatedProbe(event({category:5,algorithm:'stat',detail})),false);
  assert.equal(JSON.stringify(original),snapshot);
});
