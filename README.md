# AccessGuard — WCAG Accessibility Scanner Backend

A production-ready Node.js backend for WCAG 2.1 AA accessibility auditing of government websites. Powers the AccessGuard dashboard.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        AccessGuard                          │
│                                                             │
│  ┌──────────────┐    ┌──────────────┐   ┌───────────────┐  │
│  │   Crawler    │───▶│   Scanner    │──▶│  Orchestrator │  │
│  │              │    │              │   │               │  │
│  │ sitemap.xml  │    │ Playwright + │   │  Ties it all  │  │
│  │ link follow  │    │   axe-core   │   │  together +   │  │
│  │ robots.txt   │    │ PDF checker  │   │  DB writes    │  │
│  └──────────────┘    └──────────────┘   └───────────────┘  │
│                                                    │        │
│  ┌─────────────────────────────────────────────────▼──────┐ │
│  │              Express REST API + SSE streaming           │ │
│  │  POST /sites/:id/scans   GET /scans/:id/violations     │ │
│  └────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────┘
```

---

## Quick start

```bash
# Install dependencies
npm install

# Install Playwright browser (Chromium)
npx playwright install chromium

# Start API server
npm start
# → http://localhost:3000

# Or scan from the CLI
node src/cli.js https://arapahoe.gov
node src/cli.js https://arapahoe.gov --max-pages=50
node src/cli.js https://arapahoe.gov/permits.pdf --single
node src/cli.js https://arapahoe.gov --json > report.json
```

---

## API reference

### Register a site
```http
POST /sites
Content-Type: application/json

{
  "id": "county",
  "name": "Arapahoe County",
  "baseUrl": "https://arapahoe.gov"
}
```

### Trigger a full scan (JSON)
```http
POST /sites/county/scans
Content-Type: application/json

{ "maxPages": 100, "concurrency": 3 }
```

### Trigger a scan with live progress (SSE)
```javascript
const es = new EventSource('/sites/county/scans');
// Opens as SSE — streams events as pages are scanned
es.addEventListener('page_scanned', e => {
  const { url, done, total, violations } = JSON.parse(e.data);
  console.log(`[${done}/${total}] ${url} — ${violations} violations`);
});
es.addEventListener('done', e => {
  const result = JSON.parse(e.data);
  console.log('Score:', result.summary.score);
  es.close();
});
```

### Get violations for a scan
```http
GET /scans/1/violations?impact=critical
GET /scans/1/violations?ruleId=image-alt
GET /scans/1/pages
```

### Quick single-URL scan
```http
POST /quick-scan
Content-Type: application/json

{ "url": "https://arapahoe.gov/permits" }
```

---

## Scan engines

| Engine | When used | Coverage |
|--------|-----------|----------|
| `playwright+axe` | Playwright installed | Full WCAG 2.1 AA (axe-core 4.9, ~90 rules) |
| `static-cheerio` | Fallback | ~6 key rules: alt text, labels, title, lang, skip links, heading order |
| `pdf-static` | PDF URLs | Tags, language, title metadata |

---

## WCAG rules covered (static engine)

| Rule ID | Criterion | Impact |
|---------|-----------|--------|
| `image-alt` | 1.1.1 Non-text Content | Critical |
| `label` | 1.3.1 Info and Relationships | Critical |
| `document-title` | 2.4.2 Page Titled | Serious |
| `html-has-lang` | 3.1.1 Language of Page | Serious |
| `bypass` | 2.4.1 Bypass Blocks | Moderate |
| `heading-order` | 1.3.1 Info and Relationships | Moderate |

With Playwright + axe-core, all ~90 WCAG 2.1 AA rules are tested.

---

## Compliance score formula

```
penalty = (critical × 4) + (serious × 2) + (moderate × 1) + (minor × 0.25)
score   = max(0, 100 − min(penalty / 10, 100))
```

A site with zero violations scores 100. Heavy critical violations drop the score quickly.

---

## Scaling to production

| Concern | Solution |
|---------|----------|
| Database | Replace in-memory store with PostgreSQL + Prisma |
| Job queue | Add BullMQ + Redis for scan queuing |
| Browser pool | Use Playwright cluster for parallel pages |
| Auth | Add API key middleware or JWT |
| Notifications | Webhook/email on scan complete |
| Scheduled scans | Set `CRON_ENABLED=true` (daily at 2am) |
| PDF deep analysis | Add pdf-lib for full structure tree inspection |

---

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | API server port |
| `CRON_ENABLED` | `false` | Enable daily auto-scans |

---

## File structure

```
accessguard/
├── src/
│   ├── index.js              # Server entry + cron setup
│   ├── db.js                 # In-memory data store
│   ├── orchestrator.js       # Full scan pipeline
│   ├── cli.js                # CLI scanner
│   ├── api/
│   │   └── api.js            # Express REST API + SSE
│   ├── crawler/
│   │   └── crawler.js        # URL discovery (sitemap + link follow)
│   └── scanner/
│       └── scanner.js        # axe-core + static + PDF analysis
├── package.json
└── README.md
```
