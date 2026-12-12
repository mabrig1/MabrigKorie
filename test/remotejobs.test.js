const test = require('node:test');
const assert = require('node:assert/strict');
const jobs = require('../data/remote-jobs');
test('remote job catalog has unique ids, HTTPS sources and drafts',()=>{assert.equal(new Set(jobs.map(j=>j.id)).size,jobs.length);for(const job of jobs){assert.ok(job.draft.length>80);assert.equal(new URL(job.url).protocol,'https:');assert.equal(new URL(job.apply).protocol,'https:');assert.ok(['Priority','Verify','Talent network','Submitted'].includes(job.level));}assert.deepEqual(jobs.filter(j=>j.level==='Submitted').map(j=>j.id),['datalens-qa']);});
test('founder route is protected and not cached',()=>{const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../routes/public.js'),'utf8');assert.match(src,/router\.get\('\/remotejobs',[\s\S]*?requireAdmin, \(req, res\)/);assert.match(src,/private, no-store/);});
