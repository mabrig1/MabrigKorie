const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const apps = require('../data/under-construction');
test('BOSAL is accurately labelled a development preview', () => {
  const app = apps.find(a => a.slug === 'bosalstore');
  assert.equal(app.status, 'Under Construction');
  assert.equal(app.live, 'https://bosalstore.online/');
  assert.equal(app.delivery, 'https://bosalstore.online/delivery/');
  assert.match(app.note, /Live demonstration only/);
  const markup = ejs.render(fs.readFileSync(path.join(__dirname,'../views/partials/under-construction.ejs'),'utf8'), {underConstruction:apps});
  assert.match(markup, /Under Construction/);
  assert.match(markup, /https:\/\/bosalstore\.online\//);
  assert.equal(ejs.render(fs.readFileSync(path.join(__dirname,'../views/partials/under-construction.ejs'),'utf8'), {underConstruction:[]}).trim(),'');
});
test('development pipeline is wired to both portfolio pages',()=>{
  const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
  assert.match(read('routes/public.js'), /underConstruction: UNDER_CONSTRUCTION/);
  assert.match(read('views/index.ejs'), /partials\/under-construction/);
  assert.match(read('views/category.ejs'), /partials\/under-construction/);
});
