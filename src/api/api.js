import express from 'express';
import { runFullScan } from '../orchestrator.js';
import { scanPages } from '../scanner/scanner.js';
import {
  upsertSite, getSite, listSites,
  getScan, listScans,
  getViolationsForScan, getViolationsByPage,
  buildSummary,
} from '../db.js';

export function createApp() {
  const app = express();
  app.use(express.json());

  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Content-Type');
    res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.get('/', (req, res) => {
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>AccessGuard API</title>
  <style>
    body { font-family: -apple-system, sans-serif; max-width: 700px; margin: 60px auto; padding: 0 20px; color: #111; }
    h1 { font-size: 2rem; margin-bottom: 4px; }
    .badge { display: inline-block; background: #22c55e; color: white; font-size: 12px; padding: 2px 10px; border-radius: 20px; margin-left: 8px; vertical-align: middle; }
    .subtitle { color: #666; margin-bottom: 40px; }
    .endpoint { background: #f4f4f5; border-radius: 8px; padding: 12px 16px; margin-bottom: 10px; font-family: monospace; font-size: 14px; }
    .method { display: inline-block; background: #3b82f6; color: white; padding: 1px 8px; border-radius: 4px; font-size: 11px; margin-right: 8px; }
    .method.post { background: #f59e0b; }
    a { color: #3b82f6; text-decoration: none; }
    a:hover { text-decoration: underline; }
    h2 { margin-top: 32px; font-size: 1rem; color: #666; text-transform: uppercase; letter-spacing: 0.05em; }
  </style>
</head>
<body>
  <h1>AccessGuard <span class="badge">live</span></h1>
  <p class="subtitle">WCAG 2.1 AA accessibility scanner for government websites</p>
  <h2>Endpoints</h2>
  <div class="endpoint"><span class="method">GET</span> <a href="/health">/health</a></div>
  <div class="endpoint"><span class="method">GET</span> <a href="/sites">/sites</a></div>
  <div class="endpoint"><span class="method post">POST</span> /sites</div>
  <div class="endpoint"><span class="method post">POST</span> /sites/:id/scans</div>
  <div class="endpoint"><span class="method">GET</span> /sites/:id/scans</div>
  <div class="endpoint"><span class="method">GET</span> /scans/:id/violations</div>
  <div class="endpoint"><span class="method">GET</span> /scans/:id/pages</div>
  <div class="endpoint"><span class="method post">POST</span> /quick-scan</div>
  <h2>Source</h2>
  <p><a href="https://github.com/codybohin/accessguard" target="_blank">github.com/codybohin/accessguard</a></p>
</body>
</html>`);
  });

  app.post('/sites', (req, res) => {
    const { id, name, baseUrl } = req.body;
    if (!id || !baseUrl) return res.status(400).json({ error: 'id and baseUrl required' });
    const site = upsertSite({ id, name: name || id, baseUrl });
    res.status(201).json(site);
  });

  app.get('/sites', (req, res) => { res.json(listSites()); });

  app.get('/sites/:siteId', (req, res) => {
    const site = getSite(req.params.siteId);
    if (!site) return res.status(404).json({ error: 'Site not found' });
    res.json(site);
  });

  app.post('/sites/:siteId/scans', async (req, res) => {
    const site = getSite(req.params.siteId);
    if (!site) return res.status(404).json({ error: 'Site not found' });
    const { maxPages = 50, concurrency = 2 } = req.body ?? {};
    try {
      const result = await runFullScan(site.baseUrl, { siteId: site.id, maxPages, concurrency, triggeredBy: 'manual' });
      res.json(result);
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  app.get('/sites/:siteId/scans', (req, res) => { res.json(listScans(req.params.siteId)); });

  app.get('/scans/:scanId', (req, res) => {
    const scan = getScan(parseInt(req.params.scanId));
    if (!scan) return res.status(404).json({ error: 'Scan not found' });
    if (scan.status === 'done' && !scan.summary) scan.summary = buildSummary(scan.id);
    res.json(scan);
  });

  app.get('/scans/:scanId/violations', (req, res) => {
    const scanId = parseInt(req.params.scanId);
    const scan = getScan(scanId);
    if (!scan) return res.status(404).json({ error: 'Scan not found' });
    let violations = getViolationsForScan(scanId);
    const { impact, ruleId, page } = req.query;
    if (impact) violations = violations.filter(v => v.impact === impact);
    if (ruleId) violations = violations.filter(v => v.ruleId === ruleId);
    if (page)   violations = violations.filter(v => v.pageUrl === page);
    res.json({ count: violations.length, violations });
  });

  app.get('/scans/:scanId/pages', (req, res) => {
    const scanId = parseInt(req.params.scanId);
    const scan = getScan(scanId);
    if (!scan) return res.status(404).json({ error: 'Scan not found' });
    const byPage = getViolationsByPage(scanId);
    const pages = Object.entries(byPage).map(([url, viols]) => ({
      url, violationCount: viols.length,
      nodeCount: viols.reduce((s, v) => s + v.nodeCount, 0),
      topImpact: ['critical','serious','moderate','minor'].find(lvl => viols.some(v => v.impact === lvl)) ?? 'minor',
      violations: viols,
    })).sort((a, b) => b.nodeCount - a.nodeCount);
    res.json({ count: pages.length, pages });
  });

  app.post('/quick-scan', async (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'url required' });
    try {
      const [result] = await scanPages([url], [], { concurrency: 1 });
      res.json({ url: result.url, engine: result.engine, success: result.success, violationCount: result.violations.length, violations: result.violations, meta: result.meta });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', ts: new Date().toISOString(), version: '1.0.0' });
  });

  return app;
}
