'use strict';
(() => {
const key='mabrig.remotejobs.tracker.v1';
const cards=[...document.querySelectorAll('#jobs article')];
let state={};try{const saved=JSON.parse(localStorage.getItem(key)||'{}');if(saved&&typeof saved==='object'&&!Array.isArray(saved))state=saved;}catch{}
function update(){document.getElementById('submittedCount').textContent=cards.filter(c=>['Submitted','Interview','Offer'].includes(c.querySelector('.track').value)).length;}
function save(){try{localStorage.setItem(key,JSON.stringify(state));}catch{}update();}
function download(name,content,type='text/plain'){const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
for(const card of cards){const id=card.dataset.id,select=card.querySelector('.track'),draft=card.querySelector('textarea'),feedback=card.querySelector('.feedback');if([...select.options].some(o=>o.value===state[id]))select.value=state[id];select.addEventListener('change',()=>{state[id]=select.value;save();});
card.querySelector('.copy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(draft.value);feedback.textContent='Draft copied.';}catch{draft.focus();draft.select();feedback.textContent='Select and copy the highlighted draft manually.';}});
card.querySelector('.download').addEventListener('click',()=>download(id+'-application.txt',draft.value));}
const query=document.getElementById('query'),category=document.getElementById('category'),level=document.getElementById('level');function filter(){let n=0;const term=query.value.trim().toLowerCase();for(const c of cards){c.hidden=!(c.textContent.toLowerCase().includes(term)&&(!category.value||c.dataset.type===category.value)&&(!level.value||c.dataset.level===level.value));if(!c.hidden)n++;}document.getElementById('count').textContent=n+' opportunities';document.getElementById('empty').hidden=n!==0;}
query.addEventListener('input',filter);category.addEventListener('change',filter);level.addEventListener('change',filter);
document.getElementById('export').addEventListener('click',()=>download('mabrig-remotejobs-tracker.json',JSON.stringify(cards.map(c=>({id:c.dataset.id,role:c.querySelector('h2').textContent,status:c.querySelector('.track').value,source:c.querySelector('.primary').href})),null,2),'application/json'));update();
})();