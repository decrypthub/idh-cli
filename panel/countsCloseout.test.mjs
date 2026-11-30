import test from 'node:test';
import assert from 'node:assert/strict';
import {withCounts,BOARDS,record,toolRecord} from './countsCloseoutHarness.mjs';

const countFailures=[];
const expectCount=(actual,expected,message)=>{if(actual!==expected)countFailures.push({message,actual,expected});};
test.after(()=>assert.deepEqual(countFailures,[],'all observed capture/sidebar/toolbar/recovery contracts'));
function sameCount(h,kind,n){
 const actual={sidebar:h.count(kind),rows:h.rows().length,summary:h.summary()};
 console.log(JSON.stringify({case:kind,...actual}));
 assert.equal(actual.rows,n);expectCount(actual.sidebar,n,kind+': sidebar must equal actual displayed rows');
 expectCount(actual.summary,`可见 ${n} 条`,kind+': toolbar must not label raw/export rows as visible');
}
for(const kind of Object.keys(BOARDS)) {
 test(`${kind}: all-hidden, mixed, filters and empty recovery use the same visible count`,async()=>withCounts(async h=>{
  const c=await h.board(kind);sameCount(h,kind,2);
  assert.equal(h.m.setHidden(h.m.categoryKey(kind==='system'?'system':kind),false),true);await h.settle();sameCount(h,kind,0);
  await h.click('显示筛选 · 1');assert.equal(h.m.store.settingsOpen,true);h.m.store.settingsOpen=false;
  h.m.setHidden(h.m.categoryKey(kind==='system'?'system':kind),true);await h.settle();sameCount(h,kind,2);
  c.filter.q='#20';await h.settle();sameCount(h,kind,1);
  c.filter.q='not-in-owned-fixture';await h.settle();sameCount(h,kind,0);await h.click('重置筛选');sameCount(h,kind,2);
  c.filter.min=50;c.filter.max=1;await h.settle();sameCount(h,kind,0);assert.match(c.filterError.value,/最小输入/);c.resetFilter();await h.settle();sameCount(h,kind,2);
  c.filter.min=4;await h.settle();sameCount(h,kind,0);c.resetFilter();await h.settle();
  h.m.store.capItems=[];c.jumpLatest();await h.settle();sameCount(h,kind,0);assert.ok(h.all().some(n=>n.type==='button'&&h.text(n)==='读取设备保留记录'));
 },{records:[record(kind,10),record(kind,20)]}));

 test(`${kind}: pause/history/clear/export and cached board isolation`,async()=>withCounts(async h=>{
  const c=await h.board(kind);sameCount(h,kind,2);const pristine=JSON.stringify(h.m.store.capItems);
  c.filter.paused=true;await h.settle();h.m.store.capItems.push(record(kind,30));await h.settle();sameCount(h,kind,2);
  const alternate=kind==='crypto'?'net':'crypto';await h.board(alternate);expectCount(h.count(kind),2,kind+': inactive paused board retains its own count');await h.board(kind);sameCount(h,kind,2);
  c.filter.paused=false;await h.settle();sameCount(h,kind,3);
  c.filter.paused=true;await h.settle();const history=[record(kind,1),record(kind,2)];
  globalThis.fetch=async input=>Response.json(new URL(String(input),'http://fixture').pathname.endsWith('/health')?{ok:true,service:'idhjd',apps:[]}:{events:history,hasOlder:0});
  assert.equal(await c.loadServerPage(10),true);await h.settle();sameCount(h,kind,5);assert.equal(c.isHistoricalMode.value,true);
  h.m.store.capItems=[record(kind,500)];await h.settle();sameCount(h,kind,5);
  c.filter.q='#1';await h.settle();sameCount(h,kind,1);await c.openExport();await c.beginExport();assert.deepEqual((await h.readDownload(0)).events.map(e=>e.seq),[1]);
  c.resetFilter();await h.settle();c.clearView();await h.settle();sameCount(h,kind,0);assert.ok(h.all().some(n=>n.type==='button'&&h.text(n)==='继续刷新'));
  assert.ok(pristine.includes('owned'));assert.equal(h.calls.filter(c=>/delete/.test(c.url)).length,0);
 },{records:[record(kind,10),record(kind,20)]}));
}

for(const kind of ['system','net'])test(`${kind}: all tool matches show zero, menu recovers them and export remains unchanged`,async()=>withCounts(async h=>{
 const c=await h.board(kind),before=JSON.stringify(h.m.store.capItems);sameCount(h,kind,0);
 assert.equal(h.all().filter(n=>h.classHas(n,'tool-probe-fold')).length,0);
 assert.equal(h.all().filter(n=>n.type==='button'&&/^(显示|隐藏)工具相关记录/.test(h.text(n))).length,0,'tool toggle stays in closed more menu');
 const recovery=h.all().find(n=>n.type==='button'&&h.text(n).trim()==='记录操作');expectCount(!!recovery,true,kind+': tool-only empty has reachable record operation');
 if(recovery)await h.click('记录操作');else {c.moreOpen.value=true;await h.settle();}
 await h.click('显示工具相关记录');sameCount(h,kind,2);
 await c.openExport();await c.beginExport();assert.deepEqual((await h.readDownload(0)).events.map(e=>e.seq),[10,20]);
 c.toolProbesExpanded.value=false;await h.settle();sameCount(h,kind,0);await c.openExport();await c.openExport();await c.beginExport();assert.deepEqual((await h.readDownload(1)).events.map(e=>e.seq),[10,20]);
 h.m.store.capItems.push(record(kind,30));await h.settle();sameCount(h,kind,1);
 assert.equal(before,JSON.stringify(h.m.store.capItems.slice(0,2)));await h.click('记录列表操作');await h.click('显示工具相关记录');sameCount(h,kind,3);
},{records:[toolRecord(kind,10),toolRecord(kind,20)]}));

test('all four default sidebar counts, board-local filters, target switch and new data never reuse another board/target',async()=>withCounts(async h=>{
 for(const kind of Object.keys(BOARDS))expectCount(h.count(kind),1,`${kind} default excludes folded tool rows`);
 for(const kind of Object.keys(BOARDS)){const c=await h.board(kind);sameCount(h,kind,1);c.filter.q='#999';await h.settle();sameCount(h,kind,0);}
 for(const kind of Object.keys(BOARDS)){await h.board(kind);sameCount(h,kind,0);}
 const net=await h.board('net');net.toolProbesExpanded.value=true;net.filter.paused=true;await h.settle();
 h.m.store.capItems=[];h.m.store.selectedDeviceKey='owned-b';h.m.setDeviceContext('owned-b');h.m.store.chosenPkg='com.owned.other';await h.settle();
 for(const kind of Object.keys(BOARDS))assert.equal(h.count(kind),0,`${kind} target cleared`);
 assert.equal(net.toolProbesExpanded.value,false);assert.equal(net.isHistoricalMode.value,false);
 h.m.store.capItems=Object.keys(BOARDS).map((kind,i)=>record(kind,100+i));await h.settle();
 for(const kind of Object.keys(BOARDS)){const c=await h.board(kind);sameCount(h,kind,0);c.filter.paused=false;c.resetFilter();await h.settle();sameCount(h,kind,1);}
},{records:[...Object.keys(BOARDS).map((kind,i)=>record(kind,10+i)),toolRecord('system',20),toolRecord('net',21)]}));

test('board-specific category/system/protocol filters and time window update their own visible count',async()=>withCounts(async h=>{
 const crypto=await h.board('crypto');sameCount(h,'crypto',2);crypto.filter.cat=8;await h.settle();sameCount(h,'crypto',1);
 const system=await h.board('system');sameCount(h,'system',2);system.filter.kind='file';await h.settle();sameCount(h,'system',1);
 const net=await h.board('net');sameCount(h,'net',2);net.filter.protocol='https';net.filter.operation='GET';net.filter.peer='owned.example';await h.settle();sameCount(h,'net',1);
 const keychain=await h.board('keychain');sameCount(h,'keychain',2);keychain.fromMs.value=75000;await h.settle();sameCount(h,'keychain',1);
 for(const kind of Object.keys(BOARDS)){await h.board(kind);sameCount(h,kind,1);}
},{records:[record('crypto',10),record('crypto',20,{category:8,algorithm:'PBKDF2-HMAC-SHA256',operation:'derive (rounds=10000)'}),record('system',30),record('system',40,{category:4,algorithm:'open',detail:'/owned/input'}),record('net',50),record('net',60,{algorithm:'DNS',operation:'getaddrinfo',detail:'owned.example.test 443 rc=0'}),record('keychain',70),record('keychain',80)]}));

test('unopened board defaults honor hidden rules; raw counts stay secondary and are not archive totals',async()=>withCounts(async h=>{
 h.m.setHidden(h.m.categoryKey('net'),false);h.m.setHidden(h.m.categoryKey('keychain'),false);await h.settle();
 expectCount(h.count('net'),0,'unopened net respects hidden rules');expectCount(h.count('keychain'),0,'unopened keychain respects hidden rules');
 const system=await h.board('system');sameCount(h,'system',1);
 const summary=h.all().find(n=>h.classHas(n,'log-summary'));const nav=h.all().filter(n=>h.classHas(n,'nav-event-count'));
 expectCount(/原始已加载 2 条/.test(summary.props.title),true,'toolbar keeps raw loaded count secondary');
 expectCount(nav.some(n=>/当前列表可见 1 条.*原始已加载 2 条.*非全部归档/.test(n.props.title)),true,'sidebar explains current window only via title');
 system.toolProbesExpanded.value=true;await h.settle();sameCount(h,'system',2);
 h.m.store.capItems=[];h.m.store.chosenPkg='';await h.settle();for(const kind of Object.keys(BOARDS))assert.equal(h.count(kind),0);
},{records:[record('system',10),toolRecord('system',20),record('net',30),record('keychain',40)]}));

test('a newer real board registration survives old-instance unmount and unregisters itself cleanly',async()=>withCounts(async h=>{
 const snapshot=()=>{const value=h.appState.loadedCounts.value.cc;return typeof value==='number'?value:value.visible;};
 const older=await h.board('crypto');older.filter.q='#10';await h.settle();expectCount(snapshot(),1,'old real instance registered');
 const newer=await h.mountSibling('crypto');newer.state.filter.q='not-an-owned-row';await h.settle();expectCount(snapshot(),0,'new real instance owns latest reader');
 await h.unmount();expectCount(snapshot(),0,'old unmount must not delete newer reader');
 newer.state.filter.q='#20';await h.settle();expectCount(snapshot(),1,'new reader still tracks query after old App unmount');
 await newer.unmount();expectCount(snapshot(),2,'unmounting final instance restores unregistered default count');
},{records:[record('crypto',10),record('crypto',20)]}));
