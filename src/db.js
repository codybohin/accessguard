/**
 * db.js — lightweight in-memory store
 * In production swap this for better-sqlite3 or postgres.
 * Schema mirrors what you'd use in a real DB.
 */

const sites = new Map();
const scans = new Map();
const violations = new Map();
let _scanId = 1;
let _violId = 1;

// ── Sites ──────────────────────────────────────────────────────────────────

export function upsertSite({ id, name, baseUrl }) {
  sites.set(id, { id, name, baseUrl, createdAt: Date.now() });
  return sites.get(id);
}

export function getSite(id) {
  return sites.get(id) ?? null;
}

export function listSites() {
  return [...sites.values()];
}

// ── Scans ──────────────────────────────────────────────────────────────────

export function createScan({ siteId, triggeredBy = 'manual' }) {
  const id = _scanId++;
  scans.set(id, {
    id,
    siteId,
    triggeredBy,
    status: 'pending',   // pending | running | done | failed
    pagesTotal: 0,
    pagesDone: 0,
    startedAt: null,
    finishedAt: null,
    summary: null,
  });
  return scans.get(id);
}

export function updateScan(id, patch) {
  const s = scans.get(id);
  if (!s) return null;
  Object.assign(s, patch);
  return s;
}

export function getScan(id) {
  return scans.get(id) ?? null;
}

export function listScans(siteId) {
  return [...scans.values()]
    .filter(s => s.siteId === siteId)
    .sort((a, b) => b.id - a.id);
}

// ── Violations ─────────────────────────────────────────────────────────────

export function saveViolations(scanId, pageUrl, axeViolations) {
  for (const v of axeViolations) {
    const id = _violId++;
    violations.set(id, {
      id,
      scanId,
      pageUrl,
      ruleId: v.id,
      description: v.description,
      helpUrl: v.helpUrl,
      impact: v.impact,           // critical | serious | moderate | minor
      wcagTags: v.tags.filter(t => t.startsWith('wcag')).join(', '),
      nodeCount: v.nodes.length,
      nodes: v.nodes.slice(0, 3).map(n => ({
        html: n.html,
        target: Array.isArray(n.target) ? n.target.join(', ') : (n.target ?? ''),
        failureSummary: n.failureSummary,
      })),
    });
  }
}

export function getViolationsForScan(scanId) {
  return [...violations.values()].filter(v => v.scanId === scanId);
}

export function getViolationsByPage(scanId) {
  const all = getViolationsForScan(scanId);
  const map = {};
  for (const v of all) {
    if (!map[v.pageUrl]) map[v.pageUrl] = [];
    map[v.pageUrl].push(v);
  }
  return map;
}

// ── Summary builder ────────────────────────────────────────────────────────

export function buildSummary(scanId) {
  const all = getViolationsForScan(scanId);
  const bySeverity = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  const byRule = {};

  for (const v of all) {
    bySeverity[v.impact] = (bySeverity[v.impact] ?? 0) + v.nodeCount;
    byRule[v.ruleId] = (byRule[v.ruleId] ?? 0) + v.nodeCount;
  }

  const topRules = Object.entries(byRule)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([ruleId, count]) => ({ ruleId, count }));

  const totalIssues = Object.values(bySeverity).reduce((a, b) => a + b, 0);

  // Simple 0-100 compliance score: penalise by severity weight
  const penalty = bySeverity.critical * 4 + bySeverity.serious * 2 +
    bySeverity.moderate * 1 + bySeverity.minor * 0.25;
  const score = Math.max(0, Math.round(100 - Math.min(penalty / 10, 100)));

  return { bySeverity, topRules, totalIssues, score };
}
