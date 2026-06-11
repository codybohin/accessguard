#!/usr/bin/env node
/**
 * cli.js — command-line scanner
 *
 * Usage:
 *   node src/cli.js https://arapahoe.gov
 *   node src/cli.js https://arapahoe.gov --max-pages 50 --format json
 *   node src/cli.js https://arapahoe.gov/page.html --single
 */

import { discoverUrls } from './crawler/crawler.js';
import { scanPages } from './scanner/scanner.js';
import { saveViolations, buildSummary, createScan, updateScan } from './db.js';

// ── ANSI colours (chalk-lite inline) ──────────────────────────────────────
const c = {
  red:    s => `\x1b[31m${s}\x1b[0m`,
  yellow: s => `\x1b[33m${s}\x1b[0m`,
  green:  s => `\x1b[32m${s}\x1b[0m`,
  cyan:   s => `\x1b[36m${s}\x1b[0m`,
  gray:   s => `\x1b[90m${s}\x1b[0m`,
  bold:   s => `\x1b[1m${s}\x1b[0m`,
  dim:    s => `\x1b[2m${s}\x1b[0m`,
};

function impactColour(impact) {
  return { critical: c.red, serious: c.yellow, moderate: c.cyan, minor: c.gray }[impact] ?? (s=>s);
}

// ── Arg parse ──────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const url  = args.find(a => a.startsWith('http'));
const maxPages   = parseInt(args.find(a => a.startsWith('--max-pages='))?.split('=')[1] ?? '200');
const formatJson = args.includes('--format=json') || args.includes('--json');
const singlePage = args.includes('--single');

if (!url) {
  console.error('Usage: node src/cli.js <url> [--max-pages=N] [--single] [--json]');
  process.exit(1);
}

// ── Main ───────────────────────────────────────────────────────────────────

async function main() {
  if (!formatJson) {
    console.log(c.bold('\n🛡  AccessGuard — WCAG 2.1 AA Scanner'));
    console.log(c.gray('────────────────────────────────────────'));
    console.log(`  Target: ${c.cyan(url)}`);
    console.log(`  Max pages: ${maxPages}`);
    console.log(c.gray('────────────────────────────────────────\n'));
  }

  let htmlPages, pdfPages;

  if (singlePage) {
    const isPdf = url.toLowerCase().endsWith('.pdf');
    htmlPages = isPdf ? [] : [url];
    pdfPages  = isPdf ? [url] : [];
  } else {
    if (!formatJson) process.stdout.write('🔍 Discovering URLs...');
    const discovered = await discoverUrls(url, {
      maxPages,
      onProgress: (p) => {
        if (!formatJson && p.phase === 'sitemap_found')
          process.stdout.write(` sitemap: ${p.count} URLs`);
        if (!formatJson && p.phase === 'crawl_progress' && p.found % 10 === 0)
          process.stdout.write(` ${p.found}`);
      },
    });
    htmlPages = discovered.htmlPages;
    pdfPages  = discovered.pdfPages;
    if (!formatJson) console.log(`\n  ✓ ${htmlPages.length} HTML pages, ${pdfPages.length} PDFs\n`);
  }

  // Create a scan record
  const scan = createScan({ siteId: 'cli', triggeredBy: 'cli' });
  updateScan(scan.id, { status: 'running', startedAt: Date.now(), pagesTotal: htmlPages.length + pdfPages.length });

  if (!formatJson) console.log('🔬 Scanning pages...\n');

  let done = 0;
  const total = htmlPages.length + pdfPages.length;

  const results = await scanPages(htmlPages, pdfPages, {
    concurrency: 3,
    onProgress: (p) => {
      done++;
      if (!formatJson) {
        const pct = Math.round(done / total * 100);
        const bar = '█'.repeat(Math.floor(pct / 5)) + '░'.repeat(20 - Math.floor(pct / 5));
        process.stdout.write(`\r  [${bar}] ${pct}% — ${p.violations} issues on ${p.url.slice(0, 50)}`);
      }
    },
  });

  if (!formatJson) process.stdout.write('\n\n');

  // Save violations
  for (const r of results) {
    if (r.success && r.violations.length) {
      saveViolations(scan.id, r.url, r.violations);
    }
  }

  const summary = buildSummary(scan.id);
  updateScan(scan.id, { status: 'done', finishedAt: Date.now(), summary });

  if (formatJson) {
    const output = {
      url,
      scannedAt: new Date().toISOString(),
      summary,
      pages: results.map(r => ({
        url: r.url,
        engine: r.engine,
        success: r.success,
        error: r.error ?? null,
        violationCount: r.violations.length,
        violations: r.violations.map(v => ({
          id: v.id,
          impact: v.impact,
          description: v.description,
          wcagTags: v.tags?.filter(t => t.startsWith('wcag')).join(', '),
          nodeCount: v.nodes.length,
          helpUrl: v.helpUrl,
        })),
      })),
    };
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  // Human-readable output
  const sev = summary.bySeverity;
  console.log(c.bold('📊 Summary'));
  console.log(c.gray('────────────────────────────────────────'));
  console.log(`  Compliance score: ${scoreColour(summary.score)(c.bold(summary.score + '%'))}`);
  console.log(`  Total issues:     ${summary.totalIssues}`);
  console.log(`  ${c.red('Critical:')}  ${sev.critical ?? 0}   ${c.yellow('Serious:')} ${sev.serious ?? 0}   ${c.cyan('Moderate:')} ${sev.moderate ?? 0}   ${c.gray('Minor:')} ${sev.minor ?? 0}`);
  console.log();

  if (summary.topRules.length) {
    console.log(c.bold('🏆 Top violations'));
    console.log(c.gray('────────────────────────────────────────'));
    for (const r of summary.topRules.slice(0, 8)) {
      console.log(`  ${c.cyan(r.ruleId.padEnd(30))} ${c.bold(String(r.count).padStart(4))} instances`);
    }
    console.log();
  }

  // Per-page breakdown (top 10)
  const pageResults = results
    .filter(r => r.violations.length > 0)
    .sort((a, b) => b.violations.length - a.violations.length)
    .slice(0, 10);

  if (pageResults.length) {
    console.log(c.bold('📄 Pages with most violations'));
    console.log(c.gray('────────────────────────────────────────'));
    for (const r of pageResults) {
      const topImpact = ['critical','serious','moderate','minor'].find(
        lvl => r.violations.some(v => v.impact === lvl)
      );
      console.log(`  ${impactColour(topImpact)('●')} ${r.url.slice(0, 60).padEnd(60)} ${c.bold(r.violations.length)} issues`);
    }
    console.log();
  }

  const failedPages = results.filter(r => !r.success);
  if (failedPages.length) {
    console.log(c.yellow(`⚠ ${failedPages.length} pages could not be scanned (timeouts / fetch errors)`));
    failedPages.slice(0, 5).forEach(r => console.log(`  ${c.gray(r.url)} — ${r.error}`));
    console.log();
  }

  console.log(c.gray(`Engine: ${results[0]?.engine ?? 'unknown'}  |  Scanned ${total} pages`));
  console.log();
}

function scoreColour(score) {
  if (score >= 80) return c.green;
  if (score >= 60) return c.yellow;
  return c.red;
}

main().catch(err => {
  console.error(c.red('Fatal error:'), err.message);
  process.exit(1);
});
