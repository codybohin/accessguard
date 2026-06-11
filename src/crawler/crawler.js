/**
 * crawler.js — URL discovery
 *
 * Strategy:
 *  1. Try sitemap.xml / sitemap_index.xml first (fast, complete)
 *  2. Fall back to recursive link crawl (Cheerio + fetch, no JS rendering)
 *  3. Respect robots.txt
 *  4. Deduplicate, normalise, and cap at maxPages
 *
 * For JS-heavy pages swap fetch+cheerio for Playwright (see scanner.js).
 */

import * as cheerio from 'cheerio';
import { parseStringPromise } from 'xml2js';

const DEFAULT_MAX_PAGES = 200;
const DEFAULT_CONCURRENCY = 5;
const CRAWL_TIMEOUT_MS = 8000;

// ── Helpers ────────────────────────────────────────────────────────────────

function normalise(href, base) {
  try {
    const u = new URL(href, base);
    u.hash = '';
    u.search = '';           // strip query strings for deduplication
    return u.href;
  } catch {
    return null;
  }
}

function sameDomain(url, base) {
  try {
    return new URL(url).hostname === new URL(base).hostname;
  } catch {
    return false;
  }
}

async function fetchText(url, timeoutMs = CRAWL_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'AccessGuard/1.0 (WCAG accessibility scanner)' },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.text();
  } catch {
    clearTimeout(timer);
    return null;
  }
}

// ── Robots.txt ─────────────────────────────────────────────────────────────

async function loadRobots(baseUrl) {
  const robotsUrl = new URL('/robots.txt', baseUrl).href;
  const text = await fetchText(robotsUrl);
  if (!text) return () => true;                // no robots.txt → allow all

  // Very simple allow/disallow parser (good enough for most gov sites)
  const disallowed = [];
  let inOurAgent = false;
  for (const line of text.split('\n')) {
    const l = line.trim().toLowerCase();
    if (l.startsWith('user-agent:')) {
      inOurAgent = l.includes('*') || l.includes('accessguard');
    }
    if (inOurAgent && l.startsWith('disallow:')) {
      const path = l.replace('disallow:', '').trim();
      if (path) disallowed.push(path);
    }
  }
  return (url) => {
    const path = new URL(url).pathname;
    return !disallowed.some(d => path.startsWith(d));
  };
}

// ── Sitemap parser ─────────────────────────────────────────────────────────

async function fetchSitemapUrls(baseUrl) {
  const candidates = [
    new URL('/sitemap.xml', baseUrl).href,
    new URL('/sitemap_index.xml', baseUrl).href,
  ];

  // Also check robots.txt for Sitemap: directive
  const robotsText = await fetchText(new URL('/robots.txt', baseUrl).href);
  if (robotsText) {
    for (const line of robotsText.split('\n')) {
      const l = line.trim();
      if (l.toLowerCase().startsWith('sitemap:')) {
        candidates.unshift(l.split(':').slice(1).join(':').trim());
      }
    }
  }

  const urls = new Set();

  for (const sitemapUrl of candidates) {
    const xml = await fetchText(sitemapUrl);
    if (!xml) continue;

    try {
      const parsed = await parseStringPromise(xml, { explicitArray: false });

      // Sitemap index → recurse into child sitemaps
      const index = parsed.sitemapindex;
      if (index?.sitemap) {
        const children = Array.isArray(index.sitemap)
          ? index.sitemap
          : [index.sitemap];
        for (const child of children.slice(0, 10)) {
          const childXml = await fetchText(child.loc);
          if (!childXml) continue;
          const childParsed = await parseStringPromise(childXml, { explicitArray: false });
          extractUrlset(childParsed, urls);
        }
        break;
      }

      extractUrlset(parsed, urls);
      if (urls.size > 0) break;
    } catch {
      continue;
    }
  }

  return [...urls];
}

function extractUrlset(parsed, urlSet) {
  const urlset = parsed.urlset;
  if (!urlset?.url) return;
  const entries = Array.isArray(urlset.url) ? urlset.url : [urlset.url];
  for (const entry of entries) {
    if (entry.loc) urlSet.add(entry.loc.trim());
  }
}

// ── Link crawl fallback ────────────────────────────────────────────────────

async function crawlLinks(baseUrl, isAllowed, maxPages, onProgress) {
  const visited = new Set();
  const queue = [baseUrl];
  const found = [];

  while (queue.length > 0 && found.length < maxPages) {
    const url = queue.shift();
    if (visited.has(url) || !isAllowed(url)) continue;
    visited.add(url);

    const html = await fetchText(url);
    if (!html) continue;

    found.push(url);
    onProgress?.({ phase: 'crawl', url, found: found.length });

    try {
      const $ = cheerio.load(html);
      $('a[href]').each((_, el) => {
        const href = $(el).attr('href');
        const abs = normalise(href, url);
        if (abs && sameDomain(abs, baseUrl) && !visited.has(abs)) {
          // Only HTML pages (skip images, downloads, anchors)
          if (!/\.(jpg|jpeg|png|gif|svg|ico|css|js|zip|mp4|mp3|woff2?)(\?|$)/i.test(abs)) {
            queue.push(abs);
          }
        }
      });
    } catch {
      // malformed HTML — skip
    }
  }

  return found;
}

// ── Main export ────────────────────────────────────────────────────────────

/**
 * discoverUrls(baseUrl, options) → string[]
 *
 * Returns a deduplicated list of URLs to scan.
 *
 * @param {string} baseUrl        Root URL of the site
 * @param {object} options
 * @param {number} options.maxPages    Cap on URLs returned (default 200)
 * @param {function} options.onProgress  Called with progress events
 */
export async function discoverUrls(baseUrl, {
  maxPages = DEFAULT_MAX_PAGES,
  onProgress = null,
} = {}) {
  onProgress?.({ phase: 'start', baseUrl });

  // 1. Try sitemap
  onProgress?.({ phase: 'sitemap', baseUrl });
  const sitemapUrls = await fetchSitemapUrls(baseUrl);

  let urls;
  if (sitemapUrls.length > 0) {
    onProgress?.({ phase: 'sitemap_found', count: sitemapUrls.length });
    urls = sitemapUrls
      .filter(u => sameDomain(u, baseUrl))
      .slice(0, maxPages);
  } else {
    // 2. Fallback: crawl links
    onProgress?.({ phase: 'crawl_start' });
    const isAllowed = await loadRobots(baseUrl);
    urls = await crawlLinks(baseUrl, isAllowed, maxPages, onProgress);
  }

  // Always include the root
  if (!urls.includes(baseUrl)) urls.unshift(baseUrl);

  // Separate HTML pages from PDFs
  const htmlPages = urls.filter(u => !u.toLowerCase().endsWith('.pdf'));
  const pdfPages  = urls.filter(u => u.toLowerCase().endsWith('.pdf'));

  onProgress?.({ phase: 'discovered', htmlCount: htmlPages.length, pdfCount: pdfPages.length });

  return { htmlPages, pdfPages };
}
