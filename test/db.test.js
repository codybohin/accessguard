/**
 * test/db.test.js — unit tests for the in-memory store
 * Run: node --input-type=module < test/db.test.js
 */

import {
  upsertSite, getSite, listSites,
  createScan, updateScan, getScan, listScans,
  saveViolations, getViolationsForScan, getViolationsByPage,
  buildSummary,
} from '../src/db.js';

let passed = 0;
let failed = 0;

function assert(label, condition) {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ ${label}`);
    failed++;
  }
}

console.log('\n─── db.js unit tests ───────────────────────────────');

// Sites
console.log('\nSites');
const site = upsertSite({ id: 'site1', name: 'Test Gov', baseUrl: 'https://test.gov' });
assert('upsertSite returns object', !!site);
assert('getSite retrieves by id', getSite('site1')?.name === 'Test Gov');
assert('listSites includes site', listSites().some(s => s.id === 'site1'));

// Scans
console.log('\nScans');
const scan = createScan({ siteId: 'site1', triggeredBy: 'test' });
assert('createScan returns object with id', typeof scan.id === 'number');
assert('initial status is pending', scan.status === 'pending');
updateScan(scan.id, { status: 'running', startedAt: Date.now() });
assert('updateScan mutates status', getScan(scan.id)?.status === 'running');
assert('listScans returns array', Array.isArray(listScans('site1')));

// Violations
console.log('\nViolations');
const fakeViolations = [
  {
    id: 'image-alt',
    description: 'Images must have alt text',
    helpUrl: 'https://example.com',
    impact: 'critical',
    tags: ['wcag2a', 'wcag111'],
    nodes: [
      { html: '<img src="x.jpg">', target: ['img'], failureSummary: 'No alt' },
      { html: '<img src="y.jpg">', target: ['img.banner'], failureSummary: 'No alt' },
    ],
  },
  {
    id: 'color-contrast',
    description: 'Contrast too low',
    helpUrl: 'https://example.com',
    impact: 'serious',
    tags: ['wcag2aa', 'wcag143'],
    nodes: [{ html: '<p>', target: 'p', failureSummary: 'Ratio 2.1:1' }],
  },
];

saveViolations(scan.id, 'https://test.gov/', fakeViolations);
saveViolations(scan.id, 'https://test.gov/page2', [fakeViolations[0]]);

const allViols = getViolationsForScan(scan.id);
assert('getViolationsForScan returns all violations', allViols.length === 3);

const byPage = getViolationsByPage(scan.id);
assert('getViolationsByPage groups correctly', Object.keys(byPage).length === 2);
assert('page1 has 2 violations', byPage['https://test.gov/'].length === 2);
assert('page2 has 1 violation', byPage['https://test.gov/page2'].length === 1);

// Summary
console.log('\nSummary');
const summary = buildSummary(scan.id);
assert('summary has bySeverity', !!summary.bySeverity);
assert('critical count is 2 nodes (image-alt × 2 pages)', summary.bySeverity.critical >= 2);
assert('serious count is 1 node', summary.bySeverity.serious === 1);
assert('totalIssues > 0', summary.totalIssues > 0);
assert('score is 0-100', summary.score >= 0 && summary.score <= 100);
assert('topRules is array', Array.isArray(summary.topRules));
assert('image-alt is top rule', summary.topRules[0]?.ruleId === 'image-alt');

// Score edge cases
console.log('\nScore edge cases');
const cleanScan = createScan({ siteId: 'site1' });
const cleanSummary = buildSummary(cleanScan.id);
assert('zero violations → score 100', cleanSummary.score === 100);

console.log(`\n─── Results: ${passed} passed, ${failed} failed ─────────────────`);
if (failed > 0) process.exit(1);
