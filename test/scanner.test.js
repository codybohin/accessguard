/**
 * test/scanner.test.js — smoke tests for the static analyser
 * Tests core parsing logic without hitting the network.
 * Run: node --input-type=module < test/scanner.test.js
 */

import * as cheerio from 'cheerio';

let passed = 0;
let failed = 0;

function assert(label, condition) {
  if (condition) { console.log(`  ✓ ${label}`); passed++; }
  else           { console.error(`  ✗ ${label}`); failed++; }
}

// ── Replicate the static-analyser logic inline ──────────────────────────

function staticAnalyse(html) {
  const $ = cheerio.load(html);
  const violations = [];

  // 1.1.1 images missing alt
  const imgsMissing = [];
  $('img').each((_, el) => {
    if ($(el).attr('alt') === undefined) imgsMissing.push(el);
  });
  if (imgsMissing.length) violations.push({ id: 'image-alt', impact: 'critical', count: imgsMissing.length });

  // form inputs missing labels
  const noLabel = [];
  $('input:not([type="hidden"]):not([type="submit"]):not([type="button"])').each((_, el) => {
    const id = $(el).attr('id');
    const hasLabel = id && $(`label[for="${id}"]`).length > 0;
    if (!hasLabel && !$(el).attr('aria-label') && !$(el).attr('aria-labelledby')) noLabel.push(el);
  });
  if (noLabel.length) violations.push({ id: 'label', impact: 'critical', count: noLabel.length });

  // document title
  if (!$('title').text().trim()) violations.push({ id: 'document-title', impact: 'serious', count: 1 });

  // html lang
  if (!$('html').attr('lang')) violations.push({ id: 'html-has-lang', impact: 'serious', count: 1 });

  // skip link
  const hasSkip = $('a[href^="#"]').first().text().toLowerCase().includes('skip');
  if (!hasSkip) violations.push({ id: 'bypass', impact: 'moderate', count: 1 });

  // heading order
  const headings = [];
  $('h1,h2,h3,h4,h5,h6').each((_, el) => headings.push(parseInt(el.tagName[1])));
  const skipped = headings.some((h, i) => i > 0 && h - headings[i - 1] > 1);
  if (skipped) violations.push({ id: 'heading-order', impact: 'moderate', count: 1 });

  return { violations, $};
}

// ── Tests ─────────────────────────────────────────────────────────────────

console.log('\n─── scanner static analysis tests ──────────────────');

// ── Test 1: fully broken page
console.log('\nFully inaccessible page');
const broken = `
<html>
<head></head>
<body>
  <img src="logo.png">
  <img src="hero.jpg">
  <input type="text" name="search">
  <h1>Title</h1>
  <h3>Skipped to h3</h3>
</body>
</html>`;

const { violations: v1 } = staticAnalyse(broken);
const ids1 = v1.map(v => v.id);
assert('detects image-alt', ids1.includes('image-alt'));
assert('image-alt count = 2', v1.find(v => v.id==='image-alt')?.count === 2);
assert('detects unlabelled input', ids1.includes('label'));
assert('detects missing document title', ids1.includes('document-title'));
assert('detects missing html lang', ids1.includes('html-has-lang'));
assert('detects missing skip link', ids1.includes('bypass'));
assert('detects heading order skip', ids1.includes('heading-order'));

// ── Test 2: fully accessible page
console.log('\nFully accessible page');
const good = `
<html lang="en">
<head><title>Permits — Arapahoe County</title></head>
<body>
  <a href="#main">Skip to main content</a>
  <img src="logo.png" alt="Arapahoe County logo">
  <main id="main">
    <h1>Permits</h1>
    <h2>Apply online</h2>
    <label for="name">Full name</label>
    <input type="text" id="name" name="name">
  </main>
</body>
</html>`;

const { violations: v2 } = staticAnalyse(good);
assert('no image-alt violation', !v2.some(v => v.id === 'image-alt'));
assert('no label violation', !v2.some(v => v.id === 'label'));
assert('no document-title violation', !v2.some(v => v.id === 'document-title'));
assert('no html-has-lang violation', !v2.some(v => v.id === 'html-has-lang'));
assert('no bypass violation', !v2.some(v => v.id === 'bypass'));
assert('no heading-order violation', !v2.some(v => v.id === 'heading-order'));

// ── Test 3: aria-label counts as accessible name
console.log('\naria-label as accessible name');
const ariaLabelled = `
<html lang="en"><head><title>Search</title></head><body>
  <a href="#c">Skip</a>
  <input type="search" aria-label="Search the site">
</body></html>`;
const { violations: v3 } = staticAnalyse(ariaLabelled);
assert('aria-label satisfies label rule', !v3.some(v => v.id === 'label'));

// ── Test 4: images with empty alt (decorative) are not flagged
console.log('\nDecorative images (empty alt)');
const decorative = `
<html lang="en"><head><title>Page</title></head><body>
  <a href="#c">Skip</a>
  <img src="divider.png" alt="">
  <h1>Content</h1>
</body></html>`;
const { violations: v4 } = staticAnalyse(decorative);
assert('empty alt="" is not flagged', !v4.some(v => v.id === 'image-alt'));

// ── Test 5: heading level continuity
console.log('\nHeading order checks');
const goodHeadings = `<html lang="en"><head><title>T</title></head><body><a href="#c">Skip</a><h1>A</h1><h2>B</h2><h3>C</h3><h2>D</h2></body></html>`;
const badHeadings  = `<html lang="en"><head><title>T</title></head><body><a href="#c">Skip</a><h1>A</h1><h4>B</h4></body></html>`;

const { violations: vGoodH } = staticAnalyse(goodHeadings);
const { violations: vBadH }  = staticAnalyse(badHeadings);
assert('sequential headings pass', !vGoodH.some(v => v.id === 'heading-order'));
assert('h1→h4 skip is detected', vBadH.some(v => v.id === 'heading-order'));

console.log(`\n─── Results: ${passed} passed, ${failed} failed ─────────────────`);
if (failed > 0) process.exit(1);
