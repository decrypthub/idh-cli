import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import * as esbuild from 'esbuild-wasm';
const panel=path.dirname(fileURLToPath(import.meta.url)),dir=await mkdtemp(path.join(os.tmpdir(),'idh-input-reference-')),out=path.join(dir,'view.mjs');
await esbuild.build({entryPoints:[path.join(panel,'src/capview.ts')],outfile:out,bundle:true,format:'esm',platform:'node',plugins:[{name:'appearance-only-fixture',setup(build){build.onResolve({filter:/^\.\/store$/},()=>({path:'appearance',namespace:'fixture'}));build.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export const panelDisplay={time:'clock'}",loader:'js'}));}}],logLevel:'silent'});
const view=await import(pathToFileURL(out));
const record=extra=>({seq:1,timeMs:1,category:0,kind:'crypto',algorithm:'SHA256',...extra});
const hex=s=>Array.from(new TextEncoder().encode(s),b=>b.toString(16).padStart(2,'0')).join('');
test('input preview uses captured input and never substitutes metadata or output',()=>{
 assert.equal(view.cryptoView(record({detail:'algorithm diagnosis',preview:'wrong metadata',outputHex:hex('OUTPUT')})).preview,'');
 assert.equal(view.cryptoView(record({inputHex:hex('actual input'),preview:'wrong',detail:'wrong'})).preview,'actual input');
});
test('binary, UTF8 and clipped byte input remain distinguishable',()=>{
 assert.equal(view.inputContentPreview(record({inputHex:'0001ff'})),'HEX 00 01 ff');
 assert.equal(view.inputContentPreview(record({inputHex:hex('真正的输入')})),'真正的输入');
 assert.equal(view.inputContentPreview(record({inputHex:hex('abc'),inLen:100})),'abc…');
 assert.equal(view.inputContentPreview(record({inputHex:'0g'})),'');
});
test('missing input is not a proven empty input and size states retain byte evidence',()=>{
 assert.equal(view.capturePreviewPlaceholder(record({inLen:0,inputHex:''})),'空输入');
 assert.equal(view.capturePreviewPlaceholder(record({inLen:0})),'无可用输入预览');
 assert.equal(view.cryptoView(record({inLen:6,inputHex:hex('abc'),outLen:32})).sizeLabel,'6 B 截断 → 32 B');
 assert.match(view.cryptoView(record({inLen:1,inputHex:'0001'})).sizeLabel,/长度不一致/);
});
test('system rows separate the real method, object and result; network keeps its native entry',()=>{
 const data=record({category:4,algorithm:'open',operation:'已记录',detail:JSON.stringify({target:'not a method',path:'/owned/a',ret:7})});
 assert.deepEqual(view.systemRow(data),{method:'open',object:'/owned/a',result:'返回 7'});
 assert.equal(view.rowLens(data),'/owned/a');
 assert.deepEqual(view.systemRow(record({category:6,algorithm:'TLS',operation:'send',detail:'peer=owned'})),{method:'TLS',object:'peer=owned',result:'send'});
});
test('native title priority is shared and operation fallback never masquerades as a crypto algorithm',()=>{
 const stat=record({category:5,kind:'observation',algorithm:'stat',operation:'已隐藏',detail:'/owned/fixture.plist'});
 assert.deepEqual(view.nativeEventTitle(stat),{text:'stat',source:'algorithm'});
 assert.deepEqual(view.systemRow(stat),{method:'stat',object:'/owned/fixture.plist',result:'已隐藏'});
 for(const category of [4,5,6,7]) {
  const native=record({category,algorithm:'  ',operation:'stat',detail:JSON.stringify({target:'not a function'})});
  assert.deepEqual(view.nativeEventTitle(native),{text:'stat',source:'operation'});
  assert.equal(view.systemRow(native).method,'stat');
 }
 assert.deepEqual(view.nativeEventTitle(record({algorithm:'',operation:''})),{text:'未记录名称',source:'missing'});
 const operationOnly=view.cryptoView(record({algorithm:'',operation:'CC_SHA256_Update'}));
 assert.equal(operationOnly.title,'调用 · CC_SHA256_Update');assert.equal(operationOnly.titleSource,'operation');
 assert.equal(view.cryptoView(record({algorithm:'',operation:''})).title,'未记录算法/调用');
});

test('preview formatting does not mutate original input/output/unknown fields',()=>{
 const data=record({inputHex:hex('owned'),outputHex:'ff',unknown:{raw:'kept'}}),before=JSON.stringify(data);
 view.cryptoView(data);view.rowLens(data);assert.equal(JSON.stringify(data),before);
});
assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep+'idh-input-reference-'));
await rm(dir,{recursive:true,force:true});
