import {writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {buildCaptureLayoutFixture} from './captureLayoutFixture.mjs';

/** Opt-in real Chromium gate: no service, phone, daemon or user tab is touched. */
export async function runCaptureLayoutGate({directory,spaceId,baseline=false}) {
 await mkdir(directory,{recursive:true});
 const html=await buildCaptureLayoutFixture(directory);
 const script=path.join(directory,'browser-layout-gate.mjs');
 const report=path.join(directory,'LAYOUT_RESULTS.json');
 const space=Number.isSafeInteger(spaceId)?`await taskSpace(${spaceId})`:`await taskSpace('IDH isolated capture layout gate')`;
 const code=`
 import assert from 'node:assert/strict';
 import {writeFile} from 'node:fs/promises';
 const task=${space},page=task.page('p1');
 await page.goto(${JSON.stringify(pathToFileURL(html).href)});
 await page.waitForFunction(()=>window.captureLayoutReady,undefined,{timeout:10000});
 const results=[],dialogs=[],failures=[];
 const near=(a,b,message)=>assert.ok(Math.abs(a-b)<1.6,message+' ('+a+' / '+b+')');
 const viewports=${JSON.stringify(baseline?[[1200,900]]:[[1200,900],[1114,760],[898,700],[540,700],[1114,500]])};
 for(const [width,height] of viewports){
  await page.cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const cases=[['system','folded'],...['crypto','system','net','keychain'].flatMap(kind=>[[kind,'empty'],[kind,'populated']]),['system','mixed']];
  for(const [kind,mode] of cases){
   await page.evaluate(({kind,mode})=>captureLayoutFixture.mount(kind,mode),{kind,mode});
   const closed=await page.evaluate(()=>captureLayoutFixture.measure());
   const result={kind,mode,width,height,closed};results.push(result);
   try{
    assert.equal(closed.width,width);assert.equal(closed.height,height);
    assert.ok(closed.documentScrollHeight<=height+2,'only the internal capture list may scroll the records');
    if(closed.probe){assert.equal(closed.probe.flexGrow,'0','the probe note must not become a growing scroll track');assert.equal(closed.probe.overflowY,'visible');assert.ok(closed.probe.height<150,'probe note must keep its natural wrapped height');}
    const start=closed.probe?.bottom??closed.pane.top;
    if(closed.head?.height){near(closed.head.top,start,'ledger header must immediately follow toolbar/natural note');near(closed.list.top,closed.head.bottom,'record viewport must immediately follow header');assert.ok(closed.head.height<45,'header must stay a single compact track');}
    else near(closed.list.top,start,'empty/narrow record viewport must start directly after toolbar/note');
    assert.equal(closed.list.overflowY,'auto');assert.ok(closed.list.height>70,'record viewport keeps usable remaining height');
    near(closed.list.bottom,closed.foot?.bottom?closed.foot.top:closed.pane.bottom,'footer stays below the scrolling viewport');
    if(closed.foot)assert.ok(closed.foot.height<60,'footer must not grow with remaining space');
    if(width>=900&&closed.firstRow&&closed.head?.height){
     near(closed.rowTitle.left,closed.headCells[1].left,'native title aligns with its actual column heading');
     near(closed.rowInput.left,closed.headCells[2].left,'input/object preview aligns with its actual column heading');
     near(closed.rowTime.right,closed.headCells[4].right,'time aligns with its actual column heading');
     assert.ok(closed.firstRow.height>=44&&closed.firstRow.height<=60,'desktop ledger keeps the reference compact row density');
    }
   }catch(error){failures.push({kind,mode,width,height,stage:'closed',error:error.message});}
   if(mode==='populated'||mode==='mixed'){
    await page.evaluate(()=>captureLayoutFixture.detail(true));
    result.open=await page.evaluate(()=>captureLayoutFixture.measure());
    try{
     assert.ok(result.open.detail.height>100,'selected record detail remains reachable');
     assert.equal(result.open.detailPane.overflowY,'auto');
     assert.ok(!result.open.head?.height,'compact selected-row list must not keep a desktop ledger header');
     assert.ok(result.open.documentScrollHeight<=height+2,'detail view must not overflow the app frame');
     if(width>700){near(result.open.list.top,result.open.probe?.bottom??result.open.pane.top,'detail list starts after its natural note');near(result.open.list.bottom,result.open.foot.top,'detail list keeps its independent scroll viewport');}
     else assert.equal(result.open.pane.display,'none','narrow screens show detail instead of crushing both panes');
    }catch(error){failures.push({kind,mode,width,height,stage:'detail',error:error.message});}
    await page.evaluate(()=>captureLayoutFixture.detail(false));result.returned=await page.evaluate(()=>captureLayoutFixture.measure());
    try{near(result.returned.list.top,closed.list.top,'closing detail restores the same header/list layout');near(result.returned.list.bottom,closed.list.bottom,'closing detail restores viewport height');}catch(error){failures.push({kind,mode,width,height,stage:'return',error:error.message});}
   }
   await writeFile(${JSON.stringify(report)},JSON.stringify({taskSpaceId:task.spaceId,results,dialogs,failures},null,2),'utf8');
  }
 }
 if(!${JSON.stringify(baseline)})for(const width of [1200,540])for(const kind of ['crypto','system','net','keychain']){
  await page.cdp('Emulation.setDeviceMetricsOverride',{width,height:700,deviceScaleFactor:1,mobile:false});
  await page.evaluate(({kind})=>captureLayoutFixture.mount(kind,'populated'),{kind});
  await page.evaluate(()=>captureLayoutFixture.filter(true));
  await page.waitForFunction(()=>{const el=document.querySelector('.n-card.n-modal');return el&&Math.abs(el.getBoundingClientRect().width-parseFloat(getComputedStyle(el).width))<1.5;},undefined,{timeout:5000});
  const filter=await page.evaluate(()=>captureLayoutFixture.measure());
  try{assert.ok(filter.modal?.height>100,'real filter modal is visible');near(filter.modal.width,Math.min(430,width-28),'filter follows the compact reference width after its opening transition');assert.ok(filter.modal.left>=0&&filter.modal.right<=width,'filter is contained in the viewport');assert.equal(filter.resetButtons,1,'filter exposes one reset action, not repeated header/footer actions');assert.equal(filter.repeatedFilterHead,0,'filter does not duplicate its own title');}catch(error){failures.push({kind,width,stage:'filter',error:error.message});}
  await page.evaluate(()=>captureLayoutFixture.filter(false));await page.evaluate(()=>captureLayoutFixture.menu(true));const menu=await page.evaluate(()=>captureLayoutFixture.measure());
  try{assert.equal(menu.menuLabels.filter(s=>s==='导出已加载记录').length,1);assert.equal(menu.menuLabels.filter(s=>s==='归档导出…').length,1);assert.ok(!menu.menuLabels.includes('导出'),'normal export names its actual loaded scope');}catch(error){failures.push({kind,width,stage:'menu',error:error.message});}
  dialogs.push({kind,width,filter,menu});await writeFile(${JSON.stringify(report)},JSON.stringify({taskSpaceId:task.spaceId,results,dialogs,failures},null,2),'utf8');
 }
 const forbidden=await page.evaluate(()=>captureLayoutFixture.forbidden);assert.deepEqual(forbidden,[],'the isolated layout gate must not make real API requests');
 await writeFile(${JSON.stringify(report)},JSON.stringify({taskSpaceId:task.spaceId,actualSfc:true,actualNaiveWidgets:true,actualShippedCss:true,syntheticRecords:true,results,dialogs,failures},null,2),'utf8');
 console.log(JSON.stringify({taskSpaceId:task.spaceId,cases:results.length,dialogs:dialogs.length,failures,report:${JSON.stringify(report)}}));
 assert.equal(failures.length,0,'real Chromium capture layout gate failed');
 `;
 await writeFile(script,code,'utf8');
 const command=['nodejs','-e',`await import('${pathToFileURL(script).href}')`];
 try {
  const result=await promisify(execFile)('ego-browser',command,{encoding:'utf8',maxBuffer:8*1024*1024});
  await writeFile(path.join(directory,'stdout.txt'),result.stdout,'utf8');await writeFile(path.join(directory,'stderr.txt'),result.stderr,'utf8');
  console.log(result.stdout);return {exit:0,report,script};
 }catch(error){
  await writeFile(path.join(directory,'stdout.txt'),error.stdout??'','utf8');await writeFile(path.join(directory,'stderr.txt'),error.stderr??String(error),'utf8');
  console.log(error.stdout??'');console.error(error.stderr??String(error));return {exit:Number(error.code)||1,report,script};
 }
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),option=name=>{const index=args.indexOf(name);return index>=0?args[index+1]:undefined;};
 const directory=option('--output');
 if(!directory)throw Error('Usage: node captureLayoutGate.mjs --output ABSOLUTE_DIRECTORY [--space ID] [--baseline]');
 const result=await runCaptureLayoutGate({directory:path.resolve(directory),spaceId:option('--space')?Number(option('--space')):undefined,baseline:args.includes('--baseline')});process.exitCode=result.exit;
}
