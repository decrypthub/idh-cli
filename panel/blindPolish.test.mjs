import test from 'node:test';import assert from 'node:assert/strict';
import {withPolish} from './polishBehaviorHarness.mjs';import {withFiles} from './filesBehaviorHarness.mjs';import {withDump,fixtureFetch} from './dumpBehaviorHarness.mjs';

test('P2 Files empty registered-engine list reports no online engine, not OS App termination',async()=>{
 await withFiles(async({c})=>{assert.match(c.message.value,/当前无在线引擎/);assert.match(c.message.value,/打开目标应用后重新读取/);assert.doesNotMatch(c.message.value,/进程不在线|应用未运行|应用已退出/);assert.equal(c.state.value,'error');assert.equal(c.preview.value,null);},
 {fetch:async()=>Response.json({ok:true,service:'idhjd',apps:[]})});
});
test('P2 Dump empty registered-engine list reports no online engine, not OS App termination',async()=>{
 await withDump(async({c})=>{assert.match(c.message.value,/当前无在线引擎/);assert.match(c.message.value,/打开目标应用后重新读取/);assert.doesNotMatch(c.message.value,/进程不在线|应用未运行|应用已退出/);assert.equal(c.state.value,'error');assert.deepEqual(c.images.value,[]);},
 {fetch:async()=>Response.json({ok:true,service:'idhjd',apps:[]})});
});
test('P2 actual DeviceMenu shows USB empty guidance and refresh; detected USB still uses existing Add operation',async()=>{
 await withPolish('DeviceMenu',async({m,text,click,calls,nodes})=>{
  await click(node=>node.props.class==='device-context');assert.match(text(),/USB 设备/);assert.match(text(),/连接数据线.*信任此电脑/);assert.match(text(),/idh connect usb/);
  assert.ok(nodes().some(node=>node.props['aria-label']==='USB 设备'));await click('刷新');assert.deepEqual(m.store.usb,['fixture-udid']);
  assert.ok(nodes().some(node=>node.props['aria-label']==='添加 USB 设备 fixture-udid'));await click(node=>node.props['aria-label']==='添加 USB 设备 fixture-udid');
  assert.ok(calls.some(call=>call.method==='POST'&&call.body?.action==='add'&&call.body.usb==='fixture-udid'));assert.ok(m.toasts.some(toast=>toast.text==='已添加 USB 设备'));
 },{usbAfterRefresh:['fixture-udid']});
});
test('P2 USB failed refresh remains readable/retryable and never claims no device or starts an Add',async()=>{
 await withPolish('DeviceMenu',async({text,click,calls,nodes})=>{await click(node=>node.props.class==='device-context');await click('刷新');assert.match(text(),/未能读取 USB 设备/);assert.match(text(),/读取失败/);assert.equal(calls.filter(call=>call.method==='POST').length,0);await click('刷新');assert.equal(calls.length,2);},
 {fetch:async()=>Response.json({error:'fixture_unavailable'},{status:503})});
});
test('P2 actual zero-hidden Settings template explains record detail menu and preserves local restore with no device mutation',async()=>{
 await withPolish('SettingsPanel',async({m,text,calls,click,settle})=>{
  assert.match(text(),/已隐藏 0 项/);assert.match(text(),/记录详情的“⋯”菜单/);assert.match(text(),/已隐藏项可在此恢复/);assert.match(text(),/仅影响显示，不改变采集或设备记录/);
  const records=JSON.stringify(m.store.capItems);assert.equal(m.setHidden('fixture-hidden-kind',false),true);await settle();assert.match(text(),/已隐藏 1 项/);await click('全部恢复');assert.match(text(),/已隐藏 0 项/);assert.equal(JSON.stringify(m.store.capItems),records);assert.equal(calls.length,0);
 });
});
test('P2 actual bound image click supplies recognizable module/device/time macho filename, unchanged target/G URL',async()=>{
 await withDump(async({m,c,downloads,downloadNames})=>{
  m.setDeviceContext('other-window');c.downloadImage(c.images.value[0]);assert.equal(downloads.length,1);assert.match(downloadNames[0],/^device-a\.dylib-device-[a-f0-9]{8}-\d{8}T\d{9}Z\.macho$/);
  const url=new URL(downloads[0],'http://fixture');assert.equal(url.searchParams.get('__idhDevice'),'device-a');assert.equal(url.searchParams.get('processGeneration'),'generation-a');assert.equal(url.searchParams.get('name'),'device-a.dylib');assert.ok(m.toasts.some(t=>t.text.startsWith('已发起下载')));assert.ok(!m.toasts.some(t=>t.text.startsWith('已下载')));
 });
});
test('P2 image filename sanitizes paths/URL secrets, bounds UTF8 length, and derives device tag from captured source',async()=>{
 await withDump(async({c})=>{
  const context={...c.imagesOrigin.value,deviceId:'https://user:DEVICE_SECRET@host/private/endpoint?token=TOKEN_SECRET'},at=new Date('2026-11-28T03:04:05.006Z');
  for(const name of ['../private/模块/Crypto Test.dylib?token=IMAGE_SECRET#frag','https://user:URL_SECRET@host/private/Crypto.dylib?token=IMAGE_SECRET','https%3A%2F%2Fuser%3AURL_SECRET%40host%2Fprivate%2FCrypto.dylib%3Ftoken%3DIMAGE_SECRET','模块'.repeat(100),'.']){
   const filename=c.imageFilename({name},context,at);assert.match(filename,/-device-[a-f0-9]{8}-20261128T030405006Z\.macho$/);assert.doesNotMatch(filename,/[\/\\:*?"<>|\u0000-\u001f]|SECRET|private|https|user|token/);assert.ok(Buffer.byteLength(filename,'utf8')<255);
  }
  const image={name:'Crypto.dylib'};assert.notEqual(c.imageFilename(image,context,at),c.imageFilename(image,{...context,deviceId:'other-device'},at));
 });
});
test('P2 image naming cannot create a download for an old device image or rejected generation',async()=>{
 await withDump(async({m,c,settle,downloads,downloadNames})=>{const old=c.images.value[0];m.store.selectedDeviceKey='device-b';await settle();c.downloadImage(old);assert.deepEqual(downloads,[]);assert.deepEqual(downloadNames,[]);c.downloadImage(c.images.value[0]);assert.equal(new URL(downloads[0],'http://fixture').searchParams.get('__idhDevice'),'device-b');assert.match(downloadNames[0],/^device-b\.dylib-device-/);});
});
