const express = require('express');
const { requireAdmin } = require('../middleware/auth');
const { recoveryReadiness } = require('../services/adminReset');
const router = express.Router();
const {release,targets,validOrigin,createReachability}=require('../services/cybersecurity-command');
const cyberReachability=createReachability();
function renderCyber(res,report){res.set('Cache-Control','no-store');res.set('X-Robots-Tag','noindex, nofollow');return res.render('admin/cybersecurity-command',{release,targets,report});}
router.get('/cybersecurity',requireAdmin,(req,res)=>renderCyber(res,cyberReachability.snapshot()));
router.post('/cybersecurity/check',requireAdmin,async(req,res)=>{if(!validOrigin(req.get('Origin')))return res.status(403).send('Same-origin request required.');try{return renderCyber(res,await cyberReachability.check());}catch{return res.status(503).send('Reachability check unavailable.');}});

router.get('/', requireAdmin, (req, res) => {
  res.render('admin/dashboard', { siteUrl: process.env.SITE_URL || '' });
});

router.get('/performance', requireAdmin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.render('admin/performance');
});

// Authenticated, read-only configuration readiness. Never expose API key or mailbox.
router.get('/recovery-health', requireAdmin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.render('admin/recovery-health', { report: recoveryReadiness() });
});

module.exports = router;
