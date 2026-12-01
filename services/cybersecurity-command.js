// Fixed public targets only. No arbitrary URLs, cookies, credentials, redirects, AI calls or scans.
const release=require('../data/cybersecurity-release');
const targets=Object.freeze([
 ['gateway','Public cybersecurity directory','https://www.mabrigkorie.org/cybersecurity'],
 ['studio','CyberSwarm custom domain','https://cyberswarm.mabrigkorie.org/'],
 ['pages','CyberSwarm Pages fallback','https://mabrig-swarmlab.pages.dev/'],
 ['preview','30-minute simulation preview','https://mabrig-swarmlab.pages.dev/preview'],
 ['swarm','SwarmLab','https://swarmlab.mabrigkorie.org/'],
 ['builder','Agent Builder','https://swarmlab.mabrigkorie.org/builder/'],
 ['verify','AppVerify','https://appverify.mabrigkorie.org/'],
 ['reality','RealityShield','https://realityshield.mabrigkorie.org/'],
 ['full','Full cybersecurity course','https://aiuniversity.mabrigkorie.org/cybersecurity/'],
 ['ai','AI Penetration Testing course','https://aiuniversity.mabrigkorie.org/ai-penetration/'],
 ['devshield','DevShield product page','https://www.mabrigkorie.org/devshield'],
 ['family','NcheNwa','https://nchenwa.mabrigkorie.org/']
].map(([id,title,url])=>Object.freeze({id,title,url})));
function classify(status){
  if(status>=200&&status<300)return 'responding';
  if(status>=300&&status<400)return 'redirect_not_followed';
  if(status===404||status===410)return 'not_found';
  return 'inconclusive_http';
}
function validOrigin(origin){return origin==='https://www.mabrigkorie.org'||origin==='https://mabrigkorie.org';}
function createReachability({fetcher=globalThis.fetch,now=Date.now,ttl=300000}={}){
 let cached=null,inFlight=null;
 async function run(){
  const rows=[];
  for(let i=0;i<targets.length;i+=3){
   const batch=targets.slice(i,i+3);
   rows.push(...await Promise.all(batch.map(async t=>{
    const started=now();
    try{
     const response=await fetcher(t.url,{method:'HEAD',redirect:'manual',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(4000),headers:{'User-Agent':'MABRIG-Command-Centre/1.0'}});
     if(response.body)await response.body.cancel();
     return {...t,state:classify(response.status),httpStatus:response.status,responseMs:Math.max(0,now()-started)};
    }catch{return {...t,state:'unverified',httpStatus:null,responseMs:null};}
   })));
  }
  return {checkedAt:new Date(now()).toISOString(),rows};
 }
 return {
  snapshot(){return cached?.report||null;},
  async check(){
   if(cached&&now()-cached.time<ttl)return cached.report;
   if(inFlight)return inFlight;
   inFlight=run().then(report=>{cached={time:now(),report};return report;}).finally(()=>{inFlight=null;});
   return inFlight;
  }
 };
}
module.exports={release,targets,classify,validOrigin,createReachability};
