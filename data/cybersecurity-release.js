// Reviewed source-control snapshot, not a live deployment or payment status.
module.exports = Object.freeze({
  checkedDate:'2026-12-01',
  releases:[
    ['Central directory','MabrigKorie',13,2],
    ['CyberSwarm / SwarmLab / Agent Builder','MABRIG-SwarmLab',35,2],
    ['AI University course enrollment','AI-University',55,3],
    ['RealityShield free-only vision','MABRIG-RealityShield-AI',2,1],
    ['AppVerify free cost safeguards','MABRIG-SwarmVerify',3,1],
    ['DevShield free cost safeguards','mabrig-devshield-ai',58,3],
    ['NcheNwa navigation','NcheNwa',9,1],
    ['Private Cybersecurity Command Centre','MabrigKorie',14,4]
  ].map(([title,repo,pr,passed])=>({title,repo,pr,passed,merged:true})),
  payments:[
    {name:'Full cybersecurity',priceNgn:30000,configured:'Live checkout reported by public catalog API on 2026-12-01',verified:false},
    {name:'AI Penetration Testing',priceNgn:15000,configured:'Live and test flags false in source; public catalog API reported disabled on 2026-12-01',verified:false}
  ],
  workloads:[
    {id:'swarm',label:'SwarmLab standard mission',calls:4},
    {id:'builder',label:'Agent Builder (conservative maximum per graph)',calls:12},
    {id:'verify',label:'AppVerify 20-role review (including free recovery)',calls:5},
    {id:'reality',label:'RealityShield optional image review',calls:1},
    {id:'devshield',label:'DevShield optional AI review',calls:1}
  ]
});
