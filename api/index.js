/**
 * api/index.js — self-contained Vercel serverless entry point
 * All logic is inlined here to avoid ESM import chain issues on Vercel
 */
import express from 'express';

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ── In-memory DB ───────────────────────────────────────────────────────────
const sites = new Map();
const scans = new Map();
const violations = new Map();
let _scanId = 1;
let _violId = 1;

function upsertSite(s) { sites.set(s.id, { ...s, createdAt: Date.now() }); return sites.get(s.id); }
function getSite(id) { return sites.get(id) ?? null; }
function listSites() { return [...sites.values()]; }
function createScan(s) {
  const id = _scanId++;
  scans.set(id, { id, ...s, status: 'pending', pagesTotal: 0, pagesDone: 0, startedAt: null, finishedAt: null, summary: null });
  return scans.get(id);
}
function updateScan(id, p) { const s = scans.get(id); if (s) Object.assign(s, p); return s; }
function getScan(id) { return scans.get(id) ?? null; }
function listScans(siteId) { return [...scans.values()].filter(s => s.siteId === siteId).sort((a,b) => b.id - a.id); }
function saveViolations(scanId, pageUrl, axeViolations) {
  for (const v of axeViolations) {
    const id = _violId++;
    violations.set(id, {
      id, scanId, pageUrl,
      ruleId: v.id, description: v.description, helpUrl: v.helpUrl,
      impact: v.impact,
      wcagTags: v.tags?.filter(t => t.startsWith('wcag')).join(', ') ?? '',
      nodeCount: v.nodes.length,
      nodes: v.nodes.slice(0,3).map(n => ({
        html: n.html,
        target: Array.isArray(n.target) ? n.target.join(', ') : (n.target ?? ''),
        failureSummary: n.failureSummary,
      })),
    });
  }
}
function getViolationsForScan(scanId) { return [...violations.values()].filter(v => v.scanId === scanId); }
function getViolationsByPage(scanId) {
  const all = getViolationsForScan(scanId);
  const map = {};
  for (const v of all) { if (!map[v.pageUrl]) map[v.pageUrl] = []; map[v.pageUrl].push(v); }
  return map;
}
function buildSummary(scanId) {
  const all = getViolationsForScan(scanId);
  const bySeverity = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  const byRule = {};
  for (const v of all) {
    bySeverity[v.impact] = (bySeverity[v.impact] ?? 0) + v.nodeCount;
    byRule[v.ruleId] = (byRule[v.ruleId] ?? 0) + v.nodeCount;
  }
  const topRules = Object.entries(byRule).sort((a,b)=>b[1]-a[1]).slice(0,10).map(([ruleId,count])=>({ruleId,count}));
  const totalIssues = Object.values(bySeverity).reduce((a,b)=>a+b,0);
  const penalty = bySeverity.critical*4 + bySeverity.serious*2 + bySeverity.moderate*1 + bySeverity.minor*0.25;
  const score = Math.max(0, Math.round(100 - Math.min(penalty/10, 100)));
  return { bySeverity, topRules, totalIssues, score };
}

// ── Static WCAG analyser (no browser needed) ───────────────────────────────
async function scanUrl(url) {
  const violations = [];
  let html;
  try {
    const { load } = await import('cheerio');
    const res = await fetch(url, {
      headers: { 'User-Agent': 'AccessGuard/1.0' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { url, success: false, violations: [], error: `HTTP ${res.status}`, engine: 'static' };
    html = await res.text();
    const $ = load(html);

    // 1.1.1 images missing alt
    const imgsMissing = [];
    $('img').each((_,el) => { if ($(el).attr('alt') === undefined) imgsMissing.push({ html: $.html(el).slice(0,200), target: $(el).attr('src')||'img', failureSummary: 'Missing alt attribute' }); });
    if (imgsMissing.length) violations.push({ id:'image-alt', description:'Images must have alternate text', helpUrl:'https://dequeuniversity.com/rules/axe/4.9/image-alt', impact:'critical', tags:['wcag2a','wcag111'], nodes:imgsMissing });

    // 1.3.1 inputs missing labels
    const noLabel = [];
    $('input:not([type="hidden"]):not([type="submit"]):not([type="button"])').each((_,el) => {
      const id = $(el).attr('id');
      if (!id || !$(`label[for="${id}"]`).length) if (!$(el).attr('aria-label') && !$(el).attr('aria-labelledby'))
        noLabel.push({ html: $.html(el).slice(0,200), target: $(el).attr('name')||'input', failureSummary: 'No accessible label' });
    });
    if (noLabel.length) violations.push({ id:'label', description:'Form elements must have labels', helpUrl:'https://dequeuniversity.com/rules/axe/4.9/label', impact:'critical', tags:['wcag2a','wcag131'], nodes:noLabel });

    // 2.4.2 document title
    if (!$('title').text().trim()) violations.push({ id:'document-title', description:'Documents must have <title>', helpUrl:'https://dequeuniversity.com/rules/axe/4.9/document-title', impact:'serious', tags:['wcag2a','wcag242'], nodes:[{html:'<head>',target:'head',failureSummary:'No title element'}] });

    // 3.1.1 html lang
    if (!$('html').attr('lang')) violations.push({ id:'html-has-lang', description:'<html> must have lang attribute', helpUrl:'https://dequeuniversity.com/rules/axe/4.9/html-has-lang', impact:'serious', tags:['wcag2a','wcag311'], nodes:[{html:'<html>',target:'html',failureSummary:'Missing lang attribute'}] });

    // 2.4.1 skip link
    if (!$('a[href^="#"]').first().text().toLowerCase().includes('skip'))
      violations.push({ id:'bypass', description:'Page must have skip navigation link', helpUrl:'https://dequeuniversity.com/rules/axe/4.9/bypass', impact:'moderate', tags:['wcag2a','wcag241'], nodes:[{html:'<body>',target:'body',failureSummary:'No skip link found'}] });

    // heading order
    const headings = [];
    $('h1,h2,h3,h4,h5,h6').each((_,el) => headings.push(parseInt(el.tagName[1])));
    const skipped = [];
    for (let i=1;i<headings.length;i++) if (headings[i]-headings[i-1]>1) skipped.push({html:`<h${headings[i]}>`,target:`h${headings[i]}`,failureSummary:`Heading skipped from h${headings[i-1]} to h${headings[i]}`});
    if (skipped.length) violations.push({ id:'heading-order', description:'Heading levels should only increase by one', helpUrl:'https://dequeuniversity.com/rules/axe/4.9/heading-order', impact:'moderate', tags:['wcag2a','wcag131'], nodes:skipped });

    return { url, success: true, violations, meta: { title: $('title').text().trim(), lang: $('html').attr('lang')||null, h1Count: $('h1').length }, engine: 'static-cheerio' };
  } catch(err) {
    return { url, success: false, violations: [], error: err.message, engine: 'static-cheerio' };
  }
}

// ── Seed demo sites ────────────────────────────────────────────────────────
upsertSite({ id:'county',  name:'Arapahoe County',      baseUrl:'https://www.arapahoegov.com' });
upsertSite({ id:'library', name:'Arapahoe Library',     baseUrl:'https://arapahoelibraries.org' });
upsertSite({ id:'parks',   name:'Arapahoe Parks & Rec', baseUrl:'https://www.arapahoegov.com/parks' });

// ── Homepage ───────────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>AccessGuard — WCAG Scanner</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#fafafa;color:#111;padding:40px 20px}
    .wrap{max-width:680px;margin:0 auto}
    h1{font-size:2rem;font-weight:600;margin-bottom:6px}
    .live{display:inline-block;background:#22c55e;color:#fff;font-size:11px;padding:2px 10px;border-radius:20px;margin-left:10px;vertical-align:middle}
    .sub{color:#666;margin-bottom:36px;font-size:1rem}
    h2{font-size:.75rem;text-transform:uppercase;letter-spacing:.08em;color:#999;margin:28px 0 10px}
    .ep{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:11px 16px;margin-bottom:8px;font-family:monospace;font-size:13px;display:flex;align-items:center;gap:10px}
    .m{background:#3b82f6;color:#fff;padding:1px 7px;border-radius:4px;font-size:10px;font-family:sans-serif;flex-shrink:0}
    .m.p{background:#f59e0b}
    a{color:#3b82f6;text-decoration:none}
    a:hover{text-decoration:underline}
    .try{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:16px;margin-top:8px}
    .try input{width:100%;padding:8px 12px;border:1px solid #d1d5db;border-radius:6px;font-size:13px;margin:8px 0}
    .try button{background:#111;color:#fff;border:none;padding:8px 18px;border-radius:6px;cursor:pointer;font-size:13px}
    .try button:hover{background:#333}
    #result{margin-top:12px;background:#f4f4f5;border-radius:6px;padding:12px;font-size:12px;font-family:monospace;white-space:pre-wrap;display:none;max-height:300px;overflow-y:auto}
  </style>
</head>
<body>
<div class="wrap">
  <h1>AccessGuard <span class="live">● live</span></h1>
  <p class="sub">WCAG 2.1 AA accessibility scanner for government websites</p>

  <h2>Try it now</h2>
  <div class="try">
    <div style="font-size:13px;color:#555;margin-bottom:4px">Enter any URL to scan for accessibility violations:</div>
    <input type="text" id="urlInput" placeholder="https://example.gov" value="https://example.com" />
    <button onclick="runScan()">Scan now</button>
    <div id="result"></div>
  </div>

  <h2>API Endpoints</h2>
  <div class="ep"><span class="m">GET</span> <a href="/health">/health</a></div>
  <div class="ep"><span class="m">GET</span> <a href="/sites">/sites</a> — list registered sites</div>
  <div class="ep"><span class="m p">POST</span> /sites — register a site</div>
  <div class="ep"><span class="m p">POST</span> /sites/:id/scans — trigger a full scan</div>
  <div class="ep"><span class="m">GET</span> /scans/:id/violations — violations for a scan</div>
  <div class="ep"><span class="m p">POST</span> /quick-scan — single URL scan</div>

  <h2>Source code</h2>
  <div class="ep"><a href="https://github.com/codybohin/accessguard" target="_blank">github.com/codybohin/accessguard</a></div>
</div>
<script>
async function runScan() {
  const url = document.getElementById('urlInput').value.trim();
  const result = document.getElementById('result');
  result.style.display = 'block';
  result.textContent = 'Scanning ' + url + '...';
  try {
    const res = await fetch('/quick-scan', {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({url})
    });
    const data = await res.json();
    if (data.violationCount === 0) {
      result.textContent = '✅ No violations found on ' + url;
    } else {
      result.textContent = '⚠ ' + data.violationCount + ' violation(s) found:\\n\\n' +
        data.violations.map(v => '[' + v.impact.toUpperCase() + '] ' + v.id + '\\n  ' + v.description + '\\n  Nodes: ' + v.nodes.length).join('\\n\\n');
    }
  } catch(e) {
    result.textContent = 'Error: ' + e.message;
  }
}
</script>
</body>
</html>`);
});

// ── API routes ─────────────────────────────────────────────────────────────
app.get('/health', (req, res) => res.json({ status:'ok', ts:new Date().toISOString(), version:'1.0.0' }));
app.get('/sites', (req, res) => res.json(listSites()));
app.get('/sites/:id', (req, res) => { const s=getSite(req.params.id); s ? res.json(s) : res.status(404).json({error:'Not found'}); });
app.post('/sites', (req, res) => {
  const {id,name,baseUrl}=req.body;
  if (!id||!baseUrl) return res.status(400).json({error:'id and baseUrl required'});
  res.status(201).json(upsertSite({id,name:name||id,baseUrl}));
});
app.get('/sites/:siteId/scans', (req, res) => res.json(listScans(req.params.siteId)));
app.post('/sites/:siteId/scans', async (req, res) => {
  const site = getSite(req.params.siteId);
  if (!site) return res.status(404).json({error:'Site not found'});
  const scan = createScan({siteId:site.id, triggeredBy:'api'});
  updateScan(scan.id, {status:'running', startedAt:Date.now()});
  try {
    const result = await scanUrl(site.baseUrl);
    if (result.success) saveViolations(scan.id, site.baseUrl, result.violations);
    const summary = buildSummary(scan.id);
    updateScan(scan.id, {status:'done', finishedAt:Date.now(), summary, pagesTotal:1, pagesDone:1});
    res.json(getScan(scan.id));
  } catch(err) {
    updateScan(scan.id, {status:'failed', error:err.message});
    res.status(500).json({error:err.message});
  }
});
app.get('/scans/:id', (req, res) => { const s=getScan(parseInt(req.params.id)); s ? res.json(s) : res.status(404).json({error:'Not found'}); });
app.get('/scans/:id/violations', (req, res) => {
  const scanId=parseInt(req.params.id);
  if (!getScan(scanId)) return res.status(404).json({error:'Not found'});
  let v=getViolationsForScan(scanId);
  if (req.query.impact) v=v.filter(x=>x.impact===req.query.impact);
  res.json({count:v.length, violations:v});
});
app.get('/scans/:id/pages', (req, res) => {
  const scanId=parseInt(req.params.id);
  if (!getScan(scanId)) return res.status(404).json({error:'Not found'});
  const byPage=getViolationsByPage(scanId);
  const pages=Object.entries(byPage).map(([url,viols])=>({url,violationCount:viols.length,nodeCount:viols.reduce((s,v)=>s+v.nodeCount,0),violations:viols})).sort((a,b)=>b.nodeCount-a.nodeCount);
  res.json({count:pages.length,pages});
});
app.post('/quick-scan', async (req, res) => {
  const {url}=req.body;
  if (!url) return res.status(400).json({error:'url required'});
  const result = await scanUrl(url);
  res.json({url:result.url, engine:result.engine, success:result.success, violationCount:result.violations.length, violations:result.violations, meta:result.meta});
});

export default app;
