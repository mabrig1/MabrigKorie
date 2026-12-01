'use strict';
const q=id=>document.getElementById(id);
const workload=[...document.querySelectorAll('.workload')];
function bounded(input){const n=Number(input.value);return Number.isInteger(n)&&n>=0&&n<=100000?n:null}
function plan(){const budget=bounded(q('budget'));const amounts=workload.map(bounded);if(budget===null||amounts.includes(null)){q('budgetResult').textContent='Enter valid whole numbers from 0 to 100,000.';return}const total=workload.reduce((sum,input,i)=>sum+Number(input.dataset.calls)*amounts[i],0);const remainder=budget-total;q('budgetResult').textContent='Estimated maximum: '+total+' requests. '+(remainder>=0?remainder+' requests left in your entered allowance.':'Exceeds your entered allowance by '+(-remainder)+' requests. Reduce planned work.')};
[q('budget'),...workload].forEach(el=>el.addEventListener('input',plan));plan();
const checks=[...document.querySelectorAll('.release-check')],key='mabrig-cyber-readiness-v1';let storageOk=true;
try{const saved=JSON.parse(localStorage.getItem(key)||'[]');if(Array.isArray(saved))checks.forEach(el=>el.checked=saved.includes(el.value))}catch{storageOk=false}
function status(){const selected=checks.filter(el=>el.checked).map(el=>el.value);q('checkCount').textContent=selected.length+'/'+checks.length+' marked by owner.'+(storageOk?'':' Local storage unavailable.');return selected}
checks.forEach(el=>el.addEventListener('change',()=>{const selected=status();try{localStorage.setItem(key,JSON.stringify(selected))}catch{storageOk=false;status()}}));status();
q('export').onclick=()=>{const report={schema:'mabrig-cyber-readiness-v1',utc:new Date().toISOString(),selfReportedChecklist:checks.map(el=>({id:el.value,marked:el.checked})),notice:'Owner-marked checklist only; not technical evidence or a certification.'};const blob=new Blob([JSON.stringify(report,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='mabrig-cyber-readiness.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
