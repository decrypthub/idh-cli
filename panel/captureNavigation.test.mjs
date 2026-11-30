import { archiveResponse } from './archiveStreamFixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { withNavigation, navigationRecord as record, deferred } from './captureNavigationHarness.mjs';

test('history boundary hasOlder=0 reports no earlier records and the actual empty board result',async()=>{
  await withNavigation(async({m,current})=>{
    m.store.capItems=[];m.store.view='cc';await m.nextTick();const crypto=current('crypto');crypto.onPageCapChange(100);
    globalThis.fetch=async()=>Response.json({events:[],hasOlder:0});
    assert.equal(await crypto.loadServerPage(null),true);assert.equal(crypto.pagedHasMore.value,false);assert.equal(crypto.rows.value.length,0);
    console.log(JSON.stringify({case:'empty-history',hasOlder:crypto.pagedHasMore.value,foot:crypto.listFootLeft.value,empty:crypto.emptyText.value}));
    assert.equal(crypto.listFootLeft.value,'已加载历史窗口 · 设备未返回更早记录');
    assert.equal(crypto.emptyText.value,'本次读取：当前设备此板块没有保留记录。');assert.doesNotMatch(crypto.emptyText.value,/删除|丢失|全部历史/);
    crypto.filter.q='not-present';assert.match(crypto.emptyText.value,/没有符合筛选/);
    crypto.filter.q='';crypto.filter.paused=true;await m.nextTick();assert.equal(crypto.listFootLeft.value,'已加载历史窗口 · 刷新已暂停');
  },{sourceRoot:process.env.IDH_CAPTURE_COUNT_SOURCE_ROOT});
});
test('history boundary hasOlder=1 alone offers continued upward loading and pause text stays unchanged',async()=>{
  await withNavigation(async({m,current})=>{
    m.store.capItems=[];m.store.view='cc';await m.nextTick();const crypto=current('crypto');crypto.onPageCapChange(100);
    globalThis.fetch=async()=>Response.json({events:Array.from({length:100},(_,i)=>record(i+1,{category:0,kind:'crypto',algorithm:'MD5',operation:'digest'})),hasOlder:1});
    assert.equal(await crypto.loadServerPage(null),true);assert.equal(crypto.pagedHasMore.value,true);assert.equal(crypto.rows.value.length,100);
    assert.equal(crypto.listFootLeft.value,'已加载历史窗口 · 向上滚动加载更早');
    crypto.filter.paused=true;await m.nextTick();assert.equal(crypto.listFootLeft.value,'已加载历史窗口 · 刷新已暂停');
  },{sourceRoot:process.env.IDH_CAPTURE_COUNT_SOURCE_ROOT});
});

test('actual App caches exactly four independent boards through tools/settings and preserves query, pause, history and selection', async () => {
  await withNavigation(async ({ m, current, captures, listeners }) => {
    const net = current('net'); net.filter.q = '#1'; net.filter.protocol = 'socket'; net.filter.operation = 'connect';
    net.filter.peer = '127'; net.fromMs.value = 500; net.filter.paused = true; await m.nextTick();
    net.pagedItems.value = [record(1)]; net.currentBeforeSeq.value = 20; net.cursorStack.value = [null];
    net.selectRow(record(1)); net.onScroll({ target: { scrollTop: 600 } }); net.detailScrollTop.value = 200;
    for (const view of ['cc', 'sy', 'kc', 'files', 'symbols', 'settings']) { m.store.view = view; await m.nextTick(); }
    assert.equal(listeners.get('click')?.size || 0, 0);
    m.store.settingsOpen = false; m.store.view = 'nt'; await m.nextTick();
    assert.equal(current('net'), net); assert.equal(captures.length, 4);
    assert.equal(net.filter.q, '#1'); assert.equal(net.filter.protocol, 'socket'); assert.equal(net.filter.peer, '127');
    assert.equal(net.filter.paused, true); assert.equal(net.fromMs.value, 500); assert.equal(net.pageNumber.value, 2);
    assert.equal(net.sel.value, 1); assert.equal(net.scrollTop.value, 600); assert.equal(net.detailScrollTop.value, 200);
    assert.equal(current('crypto').filter.q, ''); assert.equal(current('crypto').filter.paused, false);
    assert.equal(listeners.get('click')?.size, 1);
  });
});

test('deactivating an actual cached board cancels its export and prevents late downloads, then allows a fresh export', async () => {
  await withNavigation(async ({ m, current, downloads }) => {
    const net = current('net'), pending = deferred(); globalThis.fetch = async () => pending.promise;
    await net.openExport(); const exporting = net.beginExport('archive-matches');
    m.store.view = 'cc'; await m.nextTick();
    assert.equal(net.exportBusy.value, false); assert.equal(net.exportOpen.value, false); assert.equal(net.exportIntent.value, null);
    pending.resolve(archiveResponse([[record(1)]])); await exporting;
    assert.equal(downloads.length, 0); assert.equal(net.exportError.value, '');
    m.store.view = 'nt'; await m.nextTick(); await net.openExport(); await net.beginExport();
    assert.equal(downloads.length, 1);
  });
});

test('late page responses from a deactivated/reactivated board cannot mutate its new page, cursor or loading', async () => {
  for (const fail of [false, true]) await withNavigation(async ({ m, current }) => {
    const net = current('net'), old = deferred(), fresh = deferred(); let calls = 0;
    globalThis.fetch = async () => (++calls === 1 ? old.promise : fresh.promise);
    const pendingOld = net.loadServerPage(100); await new Promise(resolve=>setImmediate(resolve));
    m.store.view = 'files'; await m.nextTick(); m.store.view = 'nt'; await m.nextTick();
    const pendingFresh = net.loadServerPage(100); await new Promise(resolve=>setImmediate(resolve));
    if (fail) old.reject(Error('old page failure')); else old.resolve(Response.json({ events: [record(90)], hasOlder: 0 }));
    await pendingOld; assert.equal(net.pageLoading.value, true); assert.equal(net.pageError.value, '');
    fresh.resolve(Response.json({ events: [record(80)], hasOlder: 0 })); await pendingFresh;
    assert.deepEqual(net.rows.value.map(c => c.seq), [1,80]); assert.equal(net.pageLoading.value, false);
  });
});

test('real target changes clear cached detail/history/reading and snapshots before returning, even A-B-A', async () => {
  await withNavigation(async ({ m, current }) => {
    const net = current('net'); net.filter.paused = true; await m.nextTick(); net.sel.value = 1; net.selDetail.value = record(1);
    net.cursorStack.value = [null]; net.pagedItems.value = [record(1)]; net.scrollTop.value = 600;
    net.readingPosition.value = { seq: 1, offset: -10, scrollTop: 600, atTop: false }; net.detailScrollTop.value = 100;
    m.store.view = 'cc'; await m.nextTick(); const crypto = current('crypto'); crypto.sel.value = 2;
    m.store.selectedDeviceKey = 'device-b'; m.store.selectedDeviceKey = 'device-a';
    assert.equal(net.sel.value, null); assert.equal(crypto.sel.value, null); assert.equal(net.pagedItems.value, null);
    assert.deepEqual(net.cursorStack.value, []); assert.deepEqual(net.frozenSource.value, []);
    assert.equal(net.readingPosition.value, null); assert.equal(net.scrollTop.value, 0); assert.equal(net.detailScrollTop.value, 0);
    m.store.view = 'nt'; await m.nextTick(); assert.equal(current('net'), net); assert.equal(net.rows.value.length, 0);
  });
});

test('cached empty pause remains empty and cached historical data is not replaced by live arrivals', async () => {
  await withNavigation(async ({ m, current }) => {
    const net = current('net'); m.store.capItems = []; net.jumpLatest(); net.filter.paused = true; await m.nextTick();
    m.store.view = 'cc'; await m.nextTick(); m.store.capItems = [record(2)]; m.store.view = 'nt'; await m.nextTick();
    assert.equal(net.rows.value.length, 0); assert.equal(net.filter.paused, true);
    net.pagedItems.value = [record(1)]; net.cursorStack.value = [null]; m.store.view = 'kc'; await m.nextTick();
    m.store.capItems.push(record(3)); m.store.view = 'nt'; await m.nextTick();
    assert.deepEqual(net.rows.value.map(c => c.seq), [1]); assert.equal(net.pageNumber.value, 2);
  });
});

test('jump-latest resets detail/reading intentionally, while Escape closes detail without changing query', async () => {
  await withNavigation(async ({ current }) => {
    const net = current('net'); net.filter.q = '#1'; net.selectRow(record(1)); let prevented = false;
    net.onEscape({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true); assert.equal(net.sel.value, null); assert.equal(net.filter.q, '#1');
    net.sel.value = 1; net.readingPosition.value = { seq: 1, offset: 0, scrollTop: 600, atTop: false };
    net.cursorStack.value = [null]; net.pagedItems.value = [record(1)]; net.jumpLatest();
    assert.equal(net.sel.value, null); assert.equal(net.readingPosition.value, null); assert.equal(net.scrollTop.value, 0);
    assert.equal(net.pagedItems.value, null); assert.deepEqual(net.cursorStack.value, []);
  });
});

test('active document handlers do not accumulate across cached navigation or survive app unmount', async () => {
  await withNavigation(async ({ m, listeners, unmount }) => {
    for (const view of ['cc', 'sy', 'nt', 'kc', 'nt', 'files', 'symbols', 'cc']) {
      m.store.view = view; await m.nextTick(); assert.equal(listeners.get('click')?.size || 0, ['files', 'symbols'].includes(view) ? 0 : 1);
    }
    unmount(); assert.equal(listeners.get('click')?.size || 0, 0);
  });
});

test('filtered historical and paused contexts remain explicit instead of hiding the page or pause state', async () => {
  await withNavigation(async ({ m, current }) => {
    const net = current('net'); net.filter.q = 'SOCKET'; net.filter.paused = true; await m.nextTick();
    assert.equal(net.listFootLeft.value, '已暂停 · 筛选已加载记录');
    net.pagedItems.value = [record(1)]; net.cursorStack.value = [null];
    assert.equal(net.listFootLeft.value, '已加载历史窗口 · 刷新已暂停 · 筛选已加载记录');
  });
});

test('empty paused snapshots explain their state rather than falsely blaming search or connection', async () => {
  await withNavigation(async ({ m, current }) => {
    const net = current('net'); m.store.capItems = []; net.jumpLatest(); net.filter.paused = true; net.filter.q = 'SOCKET'; await m.nextTick();
    m.store.capItems = [record(1)]; assert.match(net.emptyText.value, /暂停快照/);
    net.filter.paused = false; await m.nextTick(); assert.equal(net.rows.value.length, 1);
    net.filter.q = 'not-present'; assert.match(net.emptyText.value, /没有符合筛选/);
  });
});


test('settings modal preserves the active board and its reading state without document actions behind the overlay', async () => {
  await withNavigation(async ({ m, current, listeners }) => {
    const net = current('net'); net.filter.q = '#1'; net.filter.paused = true; await m.nextTick(); net.selectRow(record(1));
    m.store.view = 'settings'; await m.nextTick();
    assert.equal(m.store.view, 'nt'); assert.equal(m.store.settingsOpen, true);
    assert.equal(current('net'), net); assert.equal(net.sel.value, 1); assert.equal(net.filter.q, '#1');
    assert.equal(listeners.get('click')?.size || 0, 0); assert.equal(listeners.get('keydown')?.size || 0, 0);
    m.store.settingsOpen = false; await m.nextTick();
    assert.equal(current('net'), net); assert.equal(net.filter.paused, true); assert.equal(listeners.get('click')?.size, 1);
  });
});
