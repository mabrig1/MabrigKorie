const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname,'../views/index.ejs'),'utf8');
const css = fs.readFileSync(path.join(__dirname,'../public/css/style.css'),'utf8');
test('homepage showcases recorded research before latest apps', () => {
 const start = html.indexOf('<section id="latest-research-demo"');
 assert.ok(start >= 0 && start < html.indexOf('<section id="latest-apps"'));
 assert.equal(html.match(/id="latest-research-demo"/g).length,1);
 assert.ok(html.includes('href="#latest-research-demo"'));
 const block = html.slice(start,html.indexOf('</section>',start));
 for (const s of ['1,669','9,175','796','11.03 s','9,174','one quarantined','66 recorded telemetry snapshots','excludes setup and queue time','not independently validated','https://afriherb.mabrigkorie.org/','https://afriherb-studio.pages.dev/','https://afriherb-live.mabrigkorie.org/','https://www.youtube.com/@MABRIGTechnologies']) assert.ok(block.includes(s),s);
});
test('showcase is responsive and remains visible without script', () => {
 assert.ok(css.includes('@media(max-width:760px){#latest-research-demo .afriherb-showcase{grid-template-columns:1fr}'));
 assert.ok(css.includes('#latest-research-demo .afriherb-showcase{opacity:1;transform:none}'));
});
