import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareAppControl, executeAppControl } from './src/appControl.ts';
import { setDeviceContext } from './src/api.ts';
const target = { deviceId: 'device-a', bundleId: 'com.fixture', appName: 'Fixture', deviceLabel: 'Fixture A' };
const health = { ok: true, apps: [{ bundleId: 'com.fixture', pid: 42, processGeneration: 'generation-b' }, { bundleId: 'com.fixture', pid: 41, processGeneration: 'generation-a' }] };

test('app controls read one initiating device snapshot, then send the exact confirmed generation set only on explicit execution', async () => {
 const previous = globalThis.fetch, calls: Array<{url:string;device:string|null;body:unknown}> = [];
 globalThis.fetch = async (url, init) => { calls.push({ url: String(url), device: new Headers(init?.headers).get('X-IDH-Device'), body: init?.body ? JSON.parse(String(init.body)) : null }); return Response.json(init?.method === 'POST' ? { ok: true, stopped: true } : health); };
 try { setDeviceContext('another-window-default'); const intent = await prepareAppControl(target, 'stop', () => true);
  assert.equal(calls.length, 1); assert.deepEqual(intent.processGenerations, ['generation-a','generation-b']);
  const result = await executeAppControl(intent, () => true); assert.equal(result.stopped, true);
  assert.equal(calls[1].url, '/api/apps/stop'); assert.deepEqual(calls[1].body, { bundleId:'com.fixture', processGenerations:['generation-a','generation-b'] }); assert.ok(calls.every(call => call.device === 'device-a'));
 } finally { globalThis.fetch = previous; setDeviceContext(''); }
});
test('no online Agent is not OS-process absence; both confirmed App actions carry the empty observed Agent set', async () => {
 const previous=globalThis.fetch; let body:unknown;
 globalThis.fetch=async (_url,init)=>{if(init?.method==='POST'){body=JSON.parse(String(init.body));return Response.json({ok:true,relaunched:true});}return Response.json({ok:true,apps:[]});};
 try{for(const action of ['restart','stop'] as const){const intent=await prepareAppControl(target,action,()=>true);assert.deepEqual(intent.processGenerations,[]);await executeAppControl(intent,()=>true);assert.deepEqual(body,{bundleId:'com.fixture',processGenerations:[]});}}finally{globalThis.fetch=previous;}
});
test('missing, duplicated or non-confirmed process identity cannot create a control intent',async()=>{
 const previous=globalThis.fetch;
 try{for(const value of [{ok:1,apps:[]},{ok:true},{ok:true,apps:[{bundleId:'com.fixture',pid:42}]},{...health,apps:[health.apps[0],health.apps[0]]}]){globalThis.fetch=async()=>Response.json(value);await assert.rejects(prepareAppControl(target,'stop',()=>true));}}finally{globalThis.fetch=previous;}
});
test('late preparation or a changed target prevents any write, and real server rejection is not success',async()=>{
 const previous=globalThis.fetch;let posts=0;
 globalThis.fetch=async(_url,init)=>{if(init?.method==='POST'){posts++;return Response.json({ok:false,error:'stale_generation'});}return Response.json(health);};
 try{await assert.rejects(prepareAppControl(target,'stop',()=>false),{name:'AbortError'});const intent=await prepareAppControl(target,'stop',()=>true);await assert.rejects(executeAppControl(intent,()=>false),{name:'AbortError'});assert.equal(posts,0);await assert.rejects(executeAppControl(intent,()=>true),/stale_generation/);assert.equal(posts,1);}finally{globalThis.fetch=previous;}
});
