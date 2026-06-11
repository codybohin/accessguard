/**
 * index.js — AccessGuard server
 *
 * Starts the Express API and optionally sets up cron-scheduled scans.
 *
 * Environment variables:
 *   PORT          API port (default 3000)
 *   CRON_ENABLED  Set to 'true' to enable scheduled scans
 */

import { createApp } from './api/api.js';
import { upsertSite } from './db.js';
import { runFullScan } from './orchestrator.js';

const PORT = process.env.PORT ?? 3000;

// ── Seed some demo sites ───────────────────────────────────────────────────
upsertSite({ id: 'county',  name: 'Arapahoe County',        baseUrl: 'https://www.arapahoegov.com' });
upsertSite({ id: 'library', name: 'Arapahoe Library',       baseUrl: 'https://arapahoelibraries.org' });
upsertSite({ id: 'parks',   name: 'Arapahoe Parks & Rec',   baseUrl: 'https://www.arapahoegov.com/parks' });

// ── Start API ──────────────────────────────────────────────────────────────
const app = createApp();

app.listen(PORT, () => {
  console.log(`\n🛡  AccessGuard API running on http://localhost:${PORT}`);
  console.log(`   GET  /sites                   — list registered sites`);
  console.log(`   POST /sites/:id/scans         — trigger a scan (SSE or JSON)`);
  console.log(`   GET  /scans/:id/violations    — violations for a scan`);
  console.log(`   GET  /scans/:id/pages         — violations grouped by page`);
  console.log(`   POST /quick-scan              — single URL scan`);
  console.log(`   GET  /health                  — healthcheck\n`);
});

// ── Optional cron scheduler ────────────────────────────────────────────────
if (process.env.CRON_ENABLED === 'true') {
  // Dynamic import to avoid requiring node-cron when not needed
  const { default: cron } = await import('node-cron');

  // Run all sites daily at 2am
  cron.schedule('0 2 * * *', async () => {
    const { listSites } = await import('./db.js');
    console.log('[cron] Starting scheduled scans...');
    for (const site of listSites()) {
      console.log(`[cron] Scanning ${site.name}...`);
      try {
        await runFullScan(site.baseUrl, {
          siteId: site.id,
          triggeredBy: 'cron',
          maxPages: 500,
        });
        console.log(`[cron] ✓ ${site.name} done`);
      } catch (err) {
        console.error(`[cron] ✗ ${site.name} failed:`, err.message);
      }
    }
  });
  console.log('[cron] Scheduled daily scans at 2:00 AM');
}
