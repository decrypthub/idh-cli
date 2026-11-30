import test from 'node:test';
import assert from 'node:assert/strict';
import {withPolish} from './polishBehaviorHarness.mjs';

test('actual current Settings never reads v1 or renders unowned-rule import controls',async()=>{
 const key='idh.panel.hidden-hooks.v1:com.fixture',raw='["v1-only"]';
 await withPolish('SettingsPanel',async({text,nodes,values,storageReads,calls})=>{
  assert.match(text(),/已隐藏 0 项/);assert.doesNotMatch(text(),/旧显示规则|尚未分配设备|导入当前目标|不导入/);
  assert.ok(!nodes().some(node=>String(node.props.class||'').split(/\s+/).includes('legacy-display')));
  assert.ok(!storageReads.some(read=>read.startsWith('idh.panel.hidden-hooks.v1:')));
  assert.equal(values.get(key),raw);assert.equal(calls.length,0);
 },{storageValues:{[key]:raw}});
});

test('actual current Settings retains the explicit current-connection offer for a known USB owner',async()=>{
 const connectionKey='idh.panel.hidden-hooks.v2:device-a:com.fixture',raw=JSON.stringify({schemaVersion:2,deviceId:'device-a',bundleId:'com.fixture',keys:['owned-rule']});
 await withPolish('SettingsPanel',async({m,text,nodes,settle,values,storageReads,calls})=>{
  m.store.devices=[{key:'device-a',id:'device-a',address:'owned-address',label:'Owned USB phone',online:true,selected:true,identitySource:'usb',preferenceKey:'usb:owned'}];await settle();
  assert.ok(nodes().some(node=>String(node.props.class||'').split(/\s+/).includes('current-connection-offer')));
  assert.match(text(),/当前连接保存的规则/);assert.match(text(),/当前 USB 标识和 App/);
  assert.deepEqual([...m.hiddenHooks],[],'no automatic copying');assert.equal(values.get(connectionKey),raw);
  assert.ok(!storageReads.some(read=>read.startsWith('idh.panel.hidden-hooks.v1:')));assert.equal(calls.length,0);
 },{storageValues:{[connectionKey]:raw}});
});
