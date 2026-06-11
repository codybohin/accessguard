/**
 * scanner.js — WCAG accessibility scanner
 *
 * Uses Playwright (headless Chromium) to render each page,
 * then injects and runs axe-core to detect WCAG 2.1 AA violations.
 *
 * Falls back to a fetch+cheerio static analyser for environments
 * where Playwright is unavailable (CI with no browser, etc.).
 */

import { readFileSync } from 'fs';
import { createRequire } from 'module';
import pLimit from 'p-limit';
import * as cheerio from 'cheerio';

const require = createRequire(import.meta.url);

// axe-core script path — we inject it directly into the page
const AXE_SOURCE = (() => {
  try {
    return readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  } catch {
    return null;
  }
})();

const DEFAULT_CONCURRENCY = 3;
const PAGE_TIMEOUT_MS = 20000;

// ── WCAG 2.1 AA rule set ───────────────────────────────────────────────────

// axe-core rule tags that map to WCAG 2.1 AA
const WCAG_21_AA_TAGS = [
  'wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa',
];

// ── Playwright scanner ─────────────────────────────────────────────────────

async function scanWithPlaywright(url, browser, options = {}) {
  const page = await browser.newPage();
  try {
    await page.goto(url, {
      waitUntil: 'networkidle',
      timeout: PAGE_TIMEOUT_MS,
    });

    // Inject axe-core
    await page.addScriptTag({ content: AXE_SOURCE });

    // Run axe with WCAG 2.1 AA ruleset
    const results = await page.evaluate(async (tags) => {
      return await window.axe.run(document, {
        runOnly: { type: 'tag', values: tags },
        resultTypes: ['violations'],
      });
    }, WCAG_21_AA_TAGS);

    const meta = await page.evaluate(() => ({
      title: document.title,
      lang: document.documentElement.lang,
      h1Count: document.querySelectorAll('h1').length,
    }));

    return {
      url,
      success: true,
      violations: results.violations,
      meta,
      engine: 'playwright+axe',
    };
  } catch (err) {
    return { url, success: false, violations: [], error: err.message, engine: 'playwright+axe' };
  } finally {
    await page.close();
  }
}

// ── Static (fetch + cheerio) fallback ─────────────────────────────────────
// Catches a subset of violations without a real browser.
// Useful for environments without Chromium or for quick pre-checks.

async function scanStatic(url) {
  const violations = [];

  let html;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'AccessGuard/1.0' },
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    html = await res.text();
  } catch (err) {
    return { url, success: false, violations: [], error: err.message, engine: 'static' };
  }

  const $ = cheerio.load(html);

  // 1.1.1 — Images missing alt text
  const imgsMissingAlt = [];
  $('img').each((_, el) => {
    const alt = $(el).attr('alt');
    if (alt === undefined || (alt === '' && !$(el).attr('role'))) {
      imgsMissingAlt.push({
        html: $.html(el).slice(0, 200),
        target: el.attribs.src || '(no src)',
        failureSummary: 'Element does not have an alt attribute',
      });
    }
  });
  if (imgsMissingAlt.length) {
    violations.push({
      id: 'image-alt',
      description: 'Images must have alternate text',
      helpUrl: 'https://dequeuniversity.com/rules/axe/4.9/image-alt',
      impact: 'critical',
      tags: ['wcag2a', 'wcag111'],
      nodes: imgsMissingAlt,
    });
  }

  // 1.3.1 — Inputs missing labels
  const inputsMissingLabel = [];
  $('input:not([type="hidden"]):not([type="submit"]):not([type="button"])').each((_, el) => {
    const id = $(el).attr('id');
    const ariaLabel = $(el).attr('aria-label');
    const ariaLabelledby = $(el).attr('aria-labelledby');
    const hasLabel = id && $(`label[for="${id}"]`).length > 0;
    if (!hasLabel && !ariaLabel && !ariaLabelledby) {
      inputsMissingLabel.push({
        html: $.html(el).slice(0, 200),
        target: el.attribs.name || el.attribs.type || 'input',
        failureSummary: 'Form element does not have an accessible name',
      });
    }
  });
  if (inputsMissingLabel.length) {
    violations.push({
      id: 'label',
      description: 'Form elements must have labels',
      helpUrl: 'https://dequeuniversity.com/rules/axe/4.9/label',
      impact: 'critical',
      tags: ['wcag2a', 'wcag131'],
      nodes: inputsMissingLabel,
    });
  }

  // 2.4.2 — Page missing title
  const title = $('title').text().trim();
  if (!title) {
    violations.push({
      id: 'document-title',
      description: 'Documents must have <title> element to aid in navigation',
      helpUrl: 'https://dequeuniversity.com/rules/axe/4.9/document-title',
      impact: 'serious',
      tags: ['wcag2a', 'wcag242'],
      nodes: [{ html: '<head>', target: 'head', failureSummary: 'Document has no title element' }],
    });
  }

  // 3.1.1 — Page language not set
  const lang = $('html').attr('lang');
  if (!lang) {
    violations.push({
      id: 'html-has-lang',
      description: '<html> element must have a lang attribute',
      helpUrl: 'https://dequeuniversity.com/rules/axe/4.9/html-has-lang',
      impact: 'serious',
      tags: ['wcag2a', 'wcag311'],
      nodes: [{ html: '<html>', target: 'html', failureSummary: 'The <html> element does not have a lang attribute' }],
    });
  }

  // 2.4.1 — Skip navigation link
  const hasSkipLink = $('a[href^="#"]').first().text().toLowerCase().includes('skip');
  if (!hasSkipLink) {
    violations.push({
      id: 'bypass',
      description: 'Page must have means to bypass repeated blocks (skip link)',
      helpUrl: 'https://dequeuniversity.com/rules/axe/4.9/bypass',
      impact: 'moderate',
      tags: ['wcag2a', 'wcag241'],
      nodes: [{ html: '<body>', target: 'body', failureSummary: 'No skip navigation link found' }],
    });
  }

  // 1.3.1 — Heading structure (checks for skipped levels)
  const headings = [];
  $('h1,h2,h3,h4,h5,h6').each((_, el) => headings.push(parseInt(el.tagName[1])));
  const skippedHeadings = [];
  for (let i = 1; i < headings.length; i++) {
    if (headings[i] - headings[i - 1] > 1) {
      skippedHeadings.push({ html: `<h${headings[i]}>`, target: `h${headings[i]}`, failureSummary: `Heading level skipped from h${headings[i-1]} to h${headings[i]}` });
    }
  }
  if (skippedHeadings.length) {
    violations.push({
      id: 'heading-order',
      description: 'Heading levels should only increase by one',
      helpUrl: 'https://dequeuniversity.com/rules/axe/4.9/heading-order',
      impact: 'moderate',
      tags: ['wcag2a', 'wcag131'],
      nodes: skippedHeadings,
    });
  }

  const meta = {
    title: $('title').text().trim(),
    lang: $('html').attr('lang') || null,
    h1Count: $('h1').length,
  };

  return { url, success: true, violations, meta, engine: 'static-cheerio' };
}

// ── PDF checker ────────────────────────────────────────────────────────────
// Basic HTTP HEAD check + heuristics. For full PDF tag analysis use pdf-lib.

async function scanPdf(url) {
  const violations = [];

  try {
    // Fetch first 2KB to check for PDF/UA markers
    const res = await fetch(url, {
      headers: { 'Range': 'bytes=0-2048', 'User-Agent': 'AccessGuard/1.0' },
      signal: AbortSignal.timeout(10000),
    });

    const buffer = await res.arrayBuffer();
    const text = new TextDecoder('latin1').decode(buffer);

    // Check for PDF/UA identifier
    const hasPdfUA = text.includes('pdfuaid');
    // Check for Tags (structure tree)
    const hasMarkInfo = text.includes('/MarkInfo') || text.includes('/Marked true');
    // Check for language
    const hasLang = text.includes('/Lang');
    // Check for title in metadata
    const hasTitle = text.includes('/Title');

    if (!hasPdfUA && !hasMarkInfo) {
      violations.push({
        id: 'pdf-tagged',
        description: 'PDF must be tagged for accessibility (PDF/UA or MarkInfo)',
        helpUrl: 'https://www.w3.org/TR/WCAG20-TECHS/PDF1.html',
        impact: 'critical',
        tags: ['wcag131', 'wcag2a'],
        nodes: [{ html: url, target: url, failureSummary: 'PDF does not appear to have a tagged structure tree' }],
      });
    }

    if (!hasLang) {
      violations.push({
        id: 'pdf-lang',
        description: 'PDF must specify document language',
        helpUrl: 'https://www.w3.org/TR/WCAG20-TECHS/PDF16.html',
        impact: 'serious',
        tags: ['wcag311', 'wcag2a'],
        nodes: [{ html: url, target: url, failureSummary: 'PDF does not declare a language' }],
      });
    }

    if (!hasTitle) {
      violations.push({
        id: 'pdf-title',
        description: 'PDF must have a document title in metadata',
        helpUrl: 'https://www.w3.org/TR/WCAG20-TECHS/PDF18.html',
        impact: 'serious',
        tags: ['wcag242', 'wcag2a'],
        nodes: [{ html: url, target: url, failureSummary: 'PDF metadata does not include a title' }],
      });
    }

  } catch (err) {
    return { url, success: false, violations: [], error: err.message, engine: 'pdf-static' };
  }

  return { url, success: true, violations, meta: { type: 'pdf' }, engine: 'pdf-static' };
}

// ── Main export ────────────────────────────────────────────────────────────

/**
 * scanPages(urls, options) — scans a list of URLs and returns results
 *
 * @param {string[]} htmlPages   HTML page URLs
 * @param {string[]} pdfPages    PDF URLs
 * @param {object}   options
 * @param {number}   options.concurrency   Parallel pages (default 3)
 * @param {boolean}  options.usePlaywright  Try Playwright first (default true)
 * @param {function} options.onProgress     Progress callback
 */
export async function scanPages(htmlPages, pdfPages = [], {
  concurrency = DEFAULT_CONCURRENCY,
  usePlaywright = true,
  onProgress = null,
} = {}) {
  const limit = pLimit(concurrency);
  const results = [];

  // Try to initialise Playwright
  let browser = null;
  if (usePlaywright && AXE_SOURCE) {
    try {
      const { chromium } = await import('playwright');
      browser = await chromium.launch({ headless: true });
    } catch {
      // Playwright not available — fall back to static
    }
  }

  const total = htmlPages.length + pdfPages.length;
  let done = 0;

  const scan = async (url, isPdf) => {
    let result;
    if (isPdf) {
      result = await scanPdf(url);
    } else if (browser) {
      result = await scanWithPlaywright(url, browser);
    } else {
      result = await scanStatic(url);
    }
    done++;
    onProgress?.({ phase: 'page_done', url, done, total, violations: result.violations.length });
    return result;
  };

  const htmlTasks = htmlPages.map(url => limit(() => scan(url, false)));
  const pdfTasks  = pdfPages.map(url  => limit(() => scan(url, true)));

  const all = await Promise.all([...htmlTasks, ...pdfTasks]);
  results.push(...all);

  if (browser) await browser.close();

  return results;
}
