/**
 * api.js — REST API for AccessGuard
 *
 * Endpoints:
 *   POST   /sites                          Register a site
 *   GET    /sites                          List all sites
 *   POST   /sites/:siteId/scans            Trigger a new scan (SSE stream)
 *   GET    /sites/:siteId/scans            List scans for a site
 *   GET    /scans/:scanId                  Get scan details + summary
 *   GET    /scans/:scanId/violations       All violations for a scan
 *   GET    /scans/:scanId/pages            Violations grouped by page
 *   POST   /quick-scan                     Single-URL scan (SSE stream)
 */

import express from 'express';
import { runFullScan } from './orchestrator.js';
import { discoverUrls } from './crawler/crawler.js';
import { scanPages } from './scanner/scanner.js';
import {
  upsertSite, getSite, listSites,
  getScan, listScans,
  getViolationsForScan, getViolationsByPage,
  buildSummary,
} from './db.js';

export function createApp() {
  const app = express();
  app.use(express.json());

  // CORS (for dashboard frontend)
  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Content-Type');
    res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // ── Sites ──────────────────────────────────────────────────────────────

  app.post('/sites', (req, res) => {
    const { id, name, baseUrl } = req.body;
    if (!id || !baseUrl) return res.status(400).json({ error: 'id and baseUrl required' });
    const site = upsertSite({ id, name: name || id, baseUrl });
    res.status(201).json(site);
  });

  app.get('/sites', (req, res) => {
    res.json(listSites());
  });

  app.get('/sites/:siteId', (req, res) => {
    const site = getSite(req.params.siteId);
    if (!site) return res.status(404).json({ error: 'Site not found' });
    res.json(site);
  });

  // ── Trigger scan (SSE) ─────────────────────────────────────────────────
  // Use Server-Sent Events so the dashboard can stream live progress.
  // Connect with: EventSource('/sites/county/scans', { method: 'POST' })
  // Or just POST and await — the final JSON is the last event.

  app.post('/sites/:siteId/scans', async (req, res) => {
    const site = getSite(req.params.siteId);
    if (!site) return res.status(404).json({ error: 'Site not found' });

    const { maxPages = 200, concurrency = 3 } = req.body ?? {};
    const sse = req.headers.accept === 'text/event-stream';

    if (sse) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
      const sendEvent = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const result = await runFullScan(site.baseUrl, {
          siteId: site.id,
          maxPages,
          concurrency,
          triggeredBy: 'manual',
          onEvent: (e) => sendEvent(e.type, e),
        });
        sendEvent('done', result);
      } catch (err) {
        sendEvent('error', { message: err.message });
      }
      res.end();
    } else {
      // Regular JSON response
      try {
        const result = await runFullScan(site.baseUrl, {
          siteId: site.id,
          maxPages,
          concurrency,
          triggeredBy: 'manual',
        });
        res.json(result);
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    }
  });

  app.get('/sites/:siteId/scans', (req, res) => {
    const scans = listScans(req.params.siteId);
    res.json(scans);
  });

  // ── Scan detail ────────────────────────────────────────────────────────

  app.get('/scans/:scanId', (req, res) => {
    const scan = getScan(parseInt(req.params.scanId));
    if (!scan) return res.status(404).json({ error: 'Scan not found' });
    if (scan.status === 'done' && !scan.summary) {
      scan.summary = buildSummary(scan.id);
    }
    res.json(scan);
  });

  app.get('/scans/:scanId/violations', (req, res) => {
    const scanId = parseInt(req.params.scanId);
    const scan = getScan(scanId);
    if (!scan) return res.status(404).json({ error: 'Scan not found' });

    let violations = getViolationsForScan(scanId);

    // Optional filters
    const { impact, ruleId, page } = req.query;
    if (impact)  violations = violations.filter(v => v.impact === impact);
    if (ruleId)  violations = violations.filter(v => v.ruleId === ruleId);
    if (page)    violations = violations.filter(v => v.pageUrl === page);

    res.json({ count: violations.length, violations });
  });

  app.get('/scans/:scanId/pages', (req, res) => {
    const scanId = parseInt(req.params.scanId);
    const scan = getScan(scanId);
    if (!scan) return res.status(404).json({ error: 'Scan not found' });

    const byPage = getViolationsByPage(scanId);
    const pages = Object.entries(byPage).map(([url, viols]) => ({
      url,
      violationCount: viols.length,
      nodeCount: viols.reduce((s, v) => s + v.nodeCount, 0),
      topImpact: ['critical','serious','moderate','minor'].find(
        lvl => viols.some(v => v.impact === lvl)
      ) ?? 'minor',
      violations: viols,
    })).sort((a, b) => b.nodeCount - a.nodeCount);

    res.json({ count: pages.length, pages });
  });

  // ── Quick single-URL scan (SSE) ────────────────────────────────────────

  app.post('/quick-scan', async (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'url required' });

    const sse = req.headers.accept === 'text/event-stream';

    const sendEvent = sse
      ? (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      : () => {};

    if (sse) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
    }

    try {
      sendEvent('log', { msg: `Scanning ${url}...` });

      const [result] = await scanPages([url], [], {
        concurrency: 1,
        onProgress: (p) => sendEvent('progress', p),
      });

      const summary = {
        url: result.url,
        engine: result.engine,
        success: result.success,
        violationCount: result.violations.length,
        violations: result.violations,
        meta: result.meta,
      };

      if (sse) {
        sendEvent('done', summary);
        res.end();
      } else {
        res.json(summary);
      }
    } catch (err) {
      if (sse) {
        sendEvent('error', { message: err.message });
        res.end();
      } else {
        res.status(500).json({ error: err.message });
      }
    }
  });

  // ── Health ─────────────────────────────────────────────────────────────

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', ts: new Date().toISOString() });
  });

  return app;
}
