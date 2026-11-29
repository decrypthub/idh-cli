import test from 'node:test';
import assert from 'node:assert/strict';
import {settingsChangeLabel,compactDeviceLabel} from './src/settingsPresentation.ts';
const catalogue=[{id:'DIGEST',title:'摘要',leaves:[{id:'SHA256',title:'SHA256'}]}];
test('setting summaries use user-facing group and field labels, not JSON paths',()=>{
 assert.equal(settingsChangeLabel(['capture','groups','DIGEST','enabled'],catalogue),'摘要 · 整组采集');
 assert.equal(settingsChangeLabel(['capture','groups','DIGEST','leaves','SHA256'],catalogue),'摘要 · SHA256');
 assert.equal(settingsChangeLabel(['noise','crypto','patterns'],catalogue),'加解密噪声 · 匹配规则');
 assert.equal(settingsChangeLabel(['spoof','device','device_name'],catalogue),'设备信息伪装 · 设备名称');
 assert.equal(settingsChangeLabel(['logging','maxFileBytes'],catalogue),'日志保留 · 单文件大小上限');
 assert.equal(settingsChangeLabel(['unknown'],catalogue),'应用配置');
});
test('compact device context preserves distinct loopback ports without claiming phone identity',()=>{
 for(const port of ['10148','10192'])assert.equal(compactDeviceLabel({label:`127.0.0.1:${port}`,address:`http://127.0.0.1:${port}`}),`本机 :${port}`);
 assert.equal(compactDeviceLabel({label:'localhost:10148',address:'http://localhost:10148'}),'本机 :10148');
 assert.equal(compactDeviceLabel({label:'[::1]:10148',address:'http://[::1]:10148'}),'本机 :10148');
});
test('compact context retains aliases, useful address suffixes and malformed-address labels',()=>{
 assert.equal(compactDeviceLabel({label:'实验机',address:'http://127.0.0.1:10148',connectionName:'实验机'}),'实验机');
 assert.equal(compactDeviceLabel({label:'192.168.200.148:8088',address:'http://192.168.200.148:8088'}).endsWith('200.148:8088'),true);
 assert.equal(compactDeviceLabel({label:'unknown',address:'not a URL'}),'unknown');
});
