import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runRefreshMatrix} from './refreshContextFixture.mjs';
const panel=path.dirname(fileURLToPath(import.meta.url));
test('actual store preserves device, App and all six boards on fresh reload without a global fallback',async()=>{
 const result=await runRefreshMatrix(path.dirname(panel),path.join(panel,'node_modules'));
 assert.equal(result.checks,16);assert.equal(result.failed,0,JSON.stringify(result.rows.filter(row=>!row.pass)));
 assert.ok(result.rows.filter(row=>row.case==='explicit-refresh').every(row=>row.noSelectionPostOnRestore));
});
