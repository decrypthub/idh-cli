import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {parse,compileTemplate} from '@vue/compiler-sfc';
test('detail icon controls have explicit distinct accessible names and export images is not labelled as a ready artifact',async()=>{
 const full=new URL('./src/components/CapDetail.vue',import.meta.url),source=await readFile(full,'utf8'),{descriptor}=parse(source,{filename:full.pathname});assert.deepEqual(compileTemplate({source:descriptor.template.content,filename:full.pathname,id:'detail-accessibility'}).errors,[]);
 for(const name of ['记录详情操作','复制事件内容','复制密钥','复制 IV','复制输入内容','复制输出内容'])assert.ok(source.includes('aria-label="'+name+'"'),name);
 const dump=await readFile(new URL('./src/components/DumpPanel.vue',import.meta.url),'utf8');assert.match(dump,/@click="downloadImage\(img\)">导出镜像/);assert.match(dump,/aria-label="`导出镜像 \$\{img.name\}`"/);
});
