import test from 'node:test';
import assert from 'node:assert/strict';
import {withCounts,BOARDS,record,toolRecord} from './countsCloseoutHarness.mjs';

for(const kind of Object.keys(BOARDS)){
 if(kind==='system'||kind==='net'){
 test(`${kind}: only-hidden empty state explains display folding and offers one-step recovery without a banner`,async()=>withCounts(async h=>{
  const c=await h.board(kind);const original=JSON.stringify(h.m.store.capItems);
  assert.equal(h.count(kind),0);assert.equal(h.rows().length,0);
  assert.ok(h.all().some(n=>n.type==='p'&&h.text(n)==='当前窗口的记录已按显示规则收起。'));
  assert.equal(h.all().filter(n=>h.classHas(n,'tool-probe-fold')).length,0);
  await h.click('查看已隐藏记录');assert.equal(c.toolProbesExpanded.value,true);
  assert.equal(h.count(kind),2);assert.equal(h.rows().length,2);assert.equal(h.summary(),'可见 2 条');
  assert.equal(h.all().filter(n=>n.type==='button'&&h.text(n)==='查看已隐藏记录').length,0);
  assert.equal(JSON.stringify(h.m.store.capItems),original);
 },{records:[toolRecord(kind,10),toolRecord(kind,20)]}));
 }
 test(`${kind}: normal nonempty list has no extra hidden-record notice or recovery button`,async()=>withCounts(async h=>{
  await h.board(kind);assert.equal(h.count(kind),1);assert.equal(h.rows().length,1);
  assert.equal(h.all().filter(n=>n.type==='button'&&h.text(n)==='查看已隐藏记录').length,0);
  assert.equal(h.all().filter(n=>h.classHas(n,'tool-probe-fold')).length,0);
 },{records:[record(kind,10),...(['system','net'].includes(kind)?[toolRecord(kind,20)]:[])]}));
}
