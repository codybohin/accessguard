/**
 * orchestrator.js — full scan pipeline
 *
 * Usage:
 *   import { runFullScan } from './orchestrator.js';
 *   const scan = await runFullScan('https://arapahoe.gov', { siteId: 1 });
 */

import { discoverUrls } from '../crawler/crawler.js';
import { scanPages } from '../scanner/scanner.js';
import {
  createScan, updateScan, saveViolations, buildSummary,
} from '../db.js';

/**
 * runFullScan(baseUrl, options)
 *
 * @param {string} baseUrl
 * @param {object} options
 * @param {number|string} options.siteId
 * @param {number}        options.maxPages    (default 200)
 * @param {number}        options.concurrency (default 3)
 * @param {string}        options.triggeredBy 'manual' | 'cron' | 'webhook'
 * @param {function}      options.onEvent     Event stream callback
 * @returns {object} finalised scan record
 */
export async function runFullScan(baseUrl, {
  siteId,
  maxPages = 200,
  concurrency = 3,
  triggeredBy = 'manual',
  onEvent = null,
} = {}) {

  const emit = (type, data = {}) => {
    onEvent?.({ type, ...data, ts: Date.now() });
  };

  // Create scan record
  const scan = createScan({ siteId, triggeredBy });
  updateScan(scan.id, { status: 'running', startedAt: Date.now() });
  emit('scan_started', { scanId: scan.id, baseUrl });

  try {
    // ── Phase 1: Discover URLs ──────────────────────────────────────────
    emit('phase', { phase: 'discovery' });

    const { htmlPages, pdfPages } = await discoverUrls(baseUrl, {
      maxPages,
      onProgress: (p) => emit('crawl_progress', p),
    });

    const pagesTotal = htmlPages.length + pdfPages.length;
    updateScan(scan.id, { pagesTotal });
    emit('discovery_done', { htmlCount: htmlPages.length, pdfCount: pdfPages.length });

    // ── Phase 2: Scan each page ─────────────────────────────────────────
    emit('phase', { phase: 'scanning' });

    const results = await scanPages(htmlPages, pdfPages, {
      concurrency,
      onProgress: (p) => {
        updateScan(scan.id, { pagesDone: p.done });
        emit('page_scanned', p);
      },
    });

    // ── Phase 3: Persist violations ─────────────────────────────────────
    emit('phase', { phase: 'saving' });

    for (const result of results) {
      if (result.success && result.violations.length > 0) {
        saveViolations(scan.id, result.url, result.violations);
      }
    }

    // ── Phase 4: Build summary ──────────────────────────────────────────
    const summary = buildSummary(scan.id);
    updateScan(scan.id, {
      status: 'done',
      finishedAt: Date.now(),
      summary,
    });

    emit('scan_done', { scanId: scan.id, summary });
    return { ...scan, summary, status: 'done' };

  } catch (err) {
    updateScan(scan.id, { status: 'failed', error: err.message, finishedAt: Date.now() });
    emit('scan_failed', { scanId: scan.id, error: err.message });
    throw err;
  }
}
