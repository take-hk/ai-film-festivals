#!/usr/bin/env node
/**
 * Daily one-way public mirror of AI film festivals, open calls, recurring
 * festival directory, and .ics calendar from https://take.hk .
 *
 * Zero external dependencies (Node >= 20).
 *
 * Usage:
 *   node scripts/sync.mjs              # fetch live from take.hk and write files
 *   node scripts/sync.mjs --from-disk  # regenerate README/CSV/meta from local data/*.json
 *   node scripts/sync.mjs --check      # verify committed files match data/*.json & pass red-line checks
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const OPPS_API = process.env.TAKE_OPPS_API || 'https://take.hk/api/opportunities.json';
const HOME_BUNDLE_API = process.env.TAKE_HOME_BUNDLE_API || 'https://take.hk/api/home-bundle.json?lang=en';
const LIBRARY_URL = process.env.TAKE_FESTIVAL_LIBRARY_URL || 'https://take.hk/en/opportunities/library/';
const ICS_URL = process.env.TAKE_OPPS_ICS_URL || 'https://take.hk/en/opportunities.ics';
const USER_AGENT = 'take-hk-ai-film-festivals/1.0 (+https://github.com/take-hk/ai-film-festivals)';

const GROUP_LABELS = {
  '影展与电影节': 'Film Festivals',
  '平台活动': 'Platform Contests',
  '竞赛与征集': 'Contests & Open Calls',
  '播出与招募': 'Distribution & Calls',
  '其他机会': 'Other Opportunities',
};

const REDLINE_PATTERNS = [
  { name: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'cloud-key', re: /\b(?:AKIA[0-9A-Z]{16}|LTAI[0-9A-Za-z]{12,24}|gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,})\b/ },
  { name: 'banned-term', re: /\u83b2\u82b1|\b\u006c\u006f\u0074\u0075\u0073\b|\u5916\u8054|\u5019\u9009\u53f0\u8d26|\u6293\u53d6\u6e90\u6e05\u5355|glider\u0039\u0039\u0039\u0039/i },
  { name: 'email-address', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
];

export function escMd(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/\s+/g, ' ')
    .trim();
}

export function safeUrl(u) {
  const s = String(u || '').trim();
  if (!/^https?:\/\//i.test(s)) return null;
  return s.replace(/\s/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

export function escCsv(val) {
  if (val == null) return '';
  let s = String(val).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
  if (/^[=+\t\r@]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function assertRedLines(fileMap) {
  const hits = [];
  for (const [rel, content] of Object.entries(fileMap)) {
    if (typeof content !== 'string') continue;
    // Inside .ics files, RFC 5545 UIDs look like <slug>@take.hk; scrub UID lines only before email check
    const textForEmail = rel.endsWith('.ics')
      ? content.replace(/^UID:[^\r\n]+$/gm, '')
      : content;
    for (const rule of REDLINE_PATTERNS) {
      const target = rule.name === 'email-address' ? textForEmail : content;
      const m = target.match(rule.re);
      if (m) hits.push(`${rel}: ${rule.name} (${m[0].slice(0, 40)})`);
    }
  }
  if (hits.length) {
    throw new Error(`Red-line check failed:\n  - ${hits.join('\n  - ')}`);
  }
}

async function fetchWithRetry(url, { asJson = false, retries = 3 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: asJson ? 'application/json' : '*/*' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        await res.body?.cancel();
        const err = new Error(`HTTP ${res.status} fetching ${url}`);
        if (res.status < 500 && res.status !== 429) throw err;
        throw err;
      }
      return asJson ? await res.json() : await res.text();
    } catch (err) {
      lastErr = err;
      if (attempt < retries && !/HTTP 4(?!29)/.test(err.message)) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
        continue;
      }
      break;
    }
  }
  throw lastErr;
}

export function extractLibraryFestivals(html) {
  const out = [];
  const seen = new Set();
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let parsed;
    try { parsed = JSON.parse(m[1]); } catch { continue; }
    const nodes = Array.isArray(parsed) ? parsed : parsed['@graph'] || [parsed];
    for (const node of nodes) {
      if (!node || !Array.isArray(node.itemListElement)) continue;
      for (const el of node.itemListElement) {
        const item = el.item || el;
        const url = safeUrl(item.url);
        const name = String(item.name || '').trim();
        if (!name || !url || !/^https:\/\/take\.hk\/en\/opportunities\/library\//.test(url)) continue;
        if (seen.has(url)) continue;
        seen.add(url);
        const slug = url.replace(/^https:\/\/take\.hk\/en\/opportunities\/library\//, '').replace(/\/+$/, '');
        out.push({
          position: Number(el.position) || out.length + 1,
          slug,
          name,
          url_en: url,
          url_zh: `https://take.hk/opportunities/library/${slug}/`,
        });
      }
    }
  }
  out.sort((a, b) => a.position - b.position || a.slug.localeCompare(b.slug));
  return out;
}

export function normalizeIcs(icsText, updatedDate) {
  if (!icsText || !icsText.includes('BEGIN:VCALENDAR') || !icsText.includes('END:VCALENDAR')) {
    throw new Error('Invalid iCalendar (.ics) payload');
  }
  const stamp = String(updatedDate || '2026-01-01').replace(/[^0-9]/g, '').slice(0, 8) || '20260101';
  // Pin DTSTAMP to dataset updated date for deterministic daily git diffs
  return icsText
    .replace(/\r\n/g, '\n')
    .replace(/^DTSTAMP:[0-9]{8}T[0-9]{6}Z$/gm, `DTSTAMP:${stamp}T000000Z`)
    .trimEnd() + '\n';
}

export function formatFee(item) {
  const f = item.fee;
  if (!f || typeof f !== 'object') return 'TBC (unverified)';
  if (f.fee_status === 'not_verified' || !f.fee_status) return 'TBC (unverified)';
  if (f.amount === 0) return 'Free (verified)';
  if (f.amount != null && Number.isFinite(Number(f.amount))) {
    const cur = f.currency ? `${f.currency} ` : '';
    return `${cur}${f.amount}`;
  }
  return String(f.fee_status);
}

export function sanitizeOpportunity(item) {
  const detailEn = safeUrl(item.detail_url_en) || (item.slug ? `https://take.hk/en/opportunities/${item.slug}/` : 'https://take.hk/en/opportunities/');
  const detailZh = safeUrl(item.detail_url) || (item.slug ? `https://take.hk/opportunities/${item.slug}/` : 'https://take.hk/opportunities/');
  const officialUrl = safeUrl(item.url);
  const titleEn = item.title_en ? String(item.title_en).trim() : null;
  const titleOrig = String(item.title || '').trim();
  return {
    slug: String(item.slug || '').trim(),
    title: titleEn || titleOrig,
    title_en: titleEn,
    title_original: titleOrig,
    is_english_translated: Boolean(titleEn),
    category: GROUP_LABELS[item.group] || 'Other Opportunities',
    status: item.status === 'open' ? 'open' : 'stale',
    deadline: item.deadline || null,
    deadline_at: item.deadline_at || null,
    deadline_tz_status: item.deadline_tz_status || 'timezone_unknown',
    fee_status: item.fee?.fee_status || 'not_verified',
    fee_display: formatFee(item),
    verified_at: item.verified_at || null,
    listed_date: item.date || null,
    official_url: officialUrl,
    take_url_en: detailEn,
    take_url_zh: detailZh,
  };
}

export function sanitizeFeatured(homeBundle) {
  const list = [];
  const seen = new Set();
  const candidates = [homeBundle?.hero_opp, ...(homeBundle?.festivals_top6 || [])].filter(Boolean);
  for (const f of candidates) {
    const id = String(f.id || f.name || '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push({
      id: f.id || null,
      name: String(f.name || '').trim(),
      status: f.status || 'open',
      verified: Boolean(f.verified),
      deadline_iso: f.deadline_iso || null,
      deadline_display: f.deadline_display || f.deadline_iso || 'TBC',
      entry_fee: f.free === true ? 'Free' : String(f.entry_fee || 'TBC (unverified)'),
      free: f.free === true,
      prize: f.prize || '—',
      prize_usd: Number.isFinite(Number(f.prize_usd)) ? Number(f.prize_usd) : null,
      location: f.location || 'online',
      official_url: safeUrl(f.url),
      checked_at: f.checked_at || null,
    });
  }
  list.sort((a, b) => String(a.deadline_iso || '9999').localeCompare(String(b.deadline_iso || '9999')) || a.name.localeCompare(b.name));
  return list;
}

export function buildCsv(opps) {
  const header = [
    'slug',
    'title',
    'category',
    'status',
    'deadline',
    'deadline_tz_status',
    'fee_status',
    'fee_display',
    'listed_date',
    'official_url',
    'take_url_en',
  ];
  const openOpps = opps.filter((o) => o.status === 'open');
  const lines = [header.join(',')];
  for (const o of openOpps) {
    lines.push(
      [
        o.slug,
        o.title,
        o.category,
        o.status,
        o.deadline || '',
        o.deadline_tz_status,
        o.fee_status,
        o.fee_display,
        o.listed_date || '',
        o.official_url || '',
        o.take_url_en,
      ]
        .map(escCsv)
        .join(',')
    );
  }
  return lines.join('\n') + '\n';
}

export function buildReadme({ updated, featured, opportunities, directory, meta }) {
  const openOpps = opportunities.filter((o) => o.status === 'open');
  const staleCount = opportunities.length - openOpps.length;

  // Table 1: Featured Verified Open Calls (with prize pools)
  const featuredLines = [
    '| Event / Contest | Prize Pool | Entry Fee | Deadline | Location | Verified | Official |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const f of featured) {
    const link = f.official_url ? `[Apply →](${f.official_url})` : '—';
    featuredLines.push(
      `| **${escMd(f.name)}** | ${escMd(f.prize)} | ${escMd(f.entry_fee)} | ${escMd(f.deadline_display)} | ${escMd(f.location)} | ${escMd(f.checked_at || '—')} | ${link} |`
    );
  }

  // Table 2: All Active Open Calls & Contests
  const openLines = [
    '| Title | Category | Deadline | Fee Status | Official | TAKE.HK Page |',
    '|---|---|---|---|---|---|',
  ];
  for (const o of openOpps) {
    const dl = o.deadline ? `${o.deadline}${o.deadline_tz_status === 'timezone_unknown' ? ' (tz TBC)' : ''}` : 'Rolling / TBC';
    const tag = o.is_english_translated ? '' : ' _(orig.)_';
    const offCell = o.official_url ? `[Official](${o.official_url})` : '—';
    openLines.push(
      `| ${escMd(o.title)}${tag} | ${escMd(o.category)} | ${escMd(dl)} | ${escMd(o.fee_display)} | ${offCell} | [Details →](${o.take_url_en}) |`
    );
  }

  // Table 3: Recurring AI Film Festivals Directory (35+)
  const dirLines = [
    '| # | Festival | Submission Guide & Materials Checklist |',
    '|---:|---|---|',
  ];
  for (const d of directory) {
    dirLines.push(`| ${d.position} | **${escMd(d.name)}** | [Materials checklist →](${d.url_en}) |`);
  }

  return `# AI Film Festivals, Contests & Open Calls — by TAKE.HK

> **Daily-synced open dataset of AI film festivals, platform contests, submission requirements, and subscribable \`.ics\` deadlines** — mirrored from **[TAKE.HK](https://take.hk/en/opportunities/)**.
>
> - **Live Open Calls Board**: [take.hk/en/opportunities/](https://take.hk/en/opportunities/) · **中文**: [take.hk/opportunities/](https://take.hk/opportunities/)
> - **Recurring Festival Submission Library (${directory.length} festivals)**: [take.hk/en/opportunities/library/](https://take.hk/en/opportunities/library/)
> - **Live Subscribable Calendar (.ics)**: [\`https://take.hk/en/opportunities.ics\`](https://take.hk/en/opportunities.ics) (or mirror [\`calendar/ai-film-festivals.ics\`](./calendar/ai-film-festivals.ics))
> - **Public JSON API**: [\`https://take.hk/api/opportunities.json\`](https://take.hk/api/opportunities.json)
> - **Data snapshot**: \`${updated}\` · **Active open calls**: \`${openOpps.length}\` (\`${staleCount}\` stale archived) · **Recurring festivals**: \`${directory.length}\` · **Calendar events**: \`${meta.ics_events}\`

---

## Subscribe to Deadlines in Your Calendar

Add the live feed URL directly to Apple Calendar, Google Calendar, or Outlook so new AI film festivals appear automatically:

\`\`\`text
https://take.hk/en/opportunities.ics
\`\`\`

---

## 1. Featured Verified Open Calls & Prize Pools (${featured.length})

${featuredLines.join('\n')}

---

## 2. All Active Open Calls & Contests (${openOpps.length})

Machine-readable exports: [\`data/opportunities-open.csv\`](./data/opportunities-open.csv) · [\`data/opportunities.json\`](./data/opportunities.json) · [Live Board](https://take.hk/en/opportunities/)

> **Honest labelling**: \`TBC (unverified)\` means the entry fee has not been independently confirmed yet — never assume it is free. \`(tz TBC)\` means the organiser published a date without a cutoff timezone; always verify on the official page.

${openLines.join('\n')}

---

## 3. Recurring AI Film Festivals Directory (${directory.length} Festivals)

Submission requirements, aspect-ratio rules, AI disclosure policies, and material checklists maintained at [take.hk/en/opportunities/library/](https://take.hk/en/opportunities/library/).

<details>
<summary>Expand all ${directory.length} recurring AI film festivals</summary>

${dirLines.join('\n')}

</details>

---

## 4. Quick Start & Verification

\`\`\`bash
# Fetch live open calls JSON directly from TAKE.HK
curl -s https://take.hk/api/opportunities.json | jq '.items[] | select(.status=="open") | {title: (.title_en // .title), deadline, detail_url_en}'

# Verify repository locally (Node >= 20, zero dependencies)
npm run verify
\`\`\`

---

## 5. TAKE.HK Open Data Ecosystem

- **AI Video Model Pricing Index**: [take-hk/ai-video-pricing-index](https://github.com/take-hk/ai-video-pricing-index) · [Live TAKE123](https://take.hk/en/take123/)
- **AI Video Industry News Mirror**: [take-hk/ai-video-news](https://github.com/take-hk/ai-video-news) · [Live News](https://take.hk/en/news/)
- **TakeSet Node Canvas (BYOK, zero markup)**: [set.take.hk](https://set.take.hk/)
- **36-Lesson AI Filmmaking Academy**: [take.hk/en/academy/course/](https://take.hk/en/academy/course/)
- **Methodology & Citation**: [\`METHODOLOGY.md\`](./METHODOLOGY.md) · [\`CITATION.cff\`](./CITATION.cff)

---

*Licensed under the [MIT License](./LICENSE). Public one-way mirror of published TAKE.HK open calls — always verify final rules and cutoff times on each organiser's official website.*
`;
}

export function generateArtifacts({ oppsPayload, homeBundle, libraryFestivals, icsRaw }, { minOpen = 1 } = {}) {
  if (!oppsPayload || !Array.isArray(oppsPayload.items) || oppsPayload.items.length < minOpen) {
    throw new Error(`Invalid opportunities payload: expected >= ${minOpen} items`);
  }
  const updated = String(oppsPayload.updated || homeBundle?.data_updated || 'unknown').slice(0, 10);
  const opportunities = oppsPayload.items
    .map(sanitizeOpportunity)
    .sort((a, b) =>
      (a.status === b.status ? 0 : a.status === 'open' ? -1 : 1) ||
      String(a.deadline || '9999-99-99').localeCompare(String(b.deadline || '9999-99-99')) ||
      a.slug.localeCompare(b.slug)
    );

  const openCount = opportunities.filter((o) => o.status === 'open').length;
  if (openCount < minOpen) {
    throw new Error(`Refusing to overwrite with only ${openCount} open opportunities (min=${minOpen})`);
  }

  const featured = sanitizeFeatured(homeBundle);
  const directory = Array.isArray(libraryFestivals) ? libraryFestivals : [];
  const icsNormalized = normalizeIcs(icsRaw, updated);
  const icsEvents = (icsNormalized.match(/^BEGIN:VEVENT$/gm) || []).length;

  const oppsJson = JSON.stringify({
    schema: 'take-ai-film-festivals-opportunities/v1',
    source: 'https://take.hk/api/opportunities.json',
    updated,
    count: opportunities.length,
    open_count: openCount,
    items: opportunities,
  }, null, 2) + '\n';

  const featuredJson = JSON.stringify({
    schema: 'take-ai-film-festivals-featured/v1',
    source: 'https://take.hk/api/home-bundle.json?lang=en',
    updated,
    count: featured.length,
    items: featured,
  }, null, 2) + '\n';

  const dirJson = JSON.stringify({
    schema: 'take-ai-film-festivals-directory/v1',
    source: 'https://take.hk/en/opportunities/library/',
    updated,
    count: directory.length,
    festivals: directory,
  }, null, 2) + '\n';

  const csv = buildCsv(opportunities);
  const snapshotHash = crypto
    .createHash('sha256')
    .update(oppsJson + '\0' + featuredJson + '\0' + dirJson + '\0' + icsNormalized)
    .digest('hex')
    .slice(0, 16);

  const meta = {
    schema: 'take-ai-film-festivals-meta/v1',
    updated,
    snapshot_sha256_16: snapshotHash,
    opportunities_total: opportunities.length,
    opportunities_open: openCount,
    opportunities_stale: opportunities.length - openCount,
    featured_verified: featured.length,
    directory_festivals: directory.length,
    ics_events: icsEvents,
  };

  const metaJson = JSON.stringify(meta, null, 2) + '\n';
  const readme = buildReadme({ updated, featured, opportunities, directory, meta });

  const files = {
    'data/opportunities.json': oppsJson,
    'data/featured-open-calls.json': featuredJson,
    'data/festival-directory.json': dirJson,
    'data/opportunities-open.csv': csv,
    'data/snapshot-meta.json': metaJson,
    'calendar/ai-film-festivals.ics': icsNormalized,
    'README.md': readme,
  };

  assertRedLines(files);
  return { files, meta };
}

function parseArgs(argv) {
  const opts = { check: false, fromDisk: false, out: ROOT };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') opts.check = true;
    else if (argv[i] === '--from-disk') opts.fromDisk = true;
    else if (argv[i] === '--out') opts.out = path.resolve(argv[++i]);
    else throw new Error(`Unknown flag: ${argv[i]}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let inputs;

  if (opts.fromDisk || opts.check) {
    const oppsDisk = JSON.parse(fs.readFileSync(path.join(opts.out, 'data/opportunities.json'), 'utf8'));
    const featDisk = JSON.parse(fs.readFileSync(path.join(opts.out, 'data/featured-open-calls.json'), 'utf8'));
    const dirDisk = JSON.parse(fs.readFileSync(path.join(opts.out, 'data/festival-directory.json'), 'utf8'));
    const icsDisk = fs.readFileSync(path.join(opts.out, 'calendar/ai-film-festivals.ics'), 'utf8');
    // Re-wrap sanitized disk records for deterministic check
    inputs = {
      oppsPayload: {
        updated: oppsDisk.updated,
        items: oppsDisk.items.map((x) => ({
          slug: x.slug,
          title: x.title_original,
          title_en: x.title_en,
          group: Object.entries(GROUP_LABELS).find(([, v]) => v === x.category)?.[0] || x.category,
          status: x.status,
          deadline: x.deadline,
          deadline_at: x.deadline_at,
          deadline_tz_status: x.deadline_tz_status,
          fee: { fee_status: x.fee_status, amount: x.fee_display === 'Free (verified)' ? 0 : null },
          verified_at: x.verified_at,
          date: x.listed_date,
          url: x.official_url,
          detail_url_en: x.take_url_en,
          detail_url: x.take_url_zh,
        })),
      },
      homeBundle: { data_updated: featDisk.updated, festivals_top6: featDisk.items.map((x) => ({ ...x, url: x.official_url })) },
      libraryFestivals: dirDisk.festivals,
      icsRaw: icsDisk,
    };
  } else {
    const [oppsPayload, homeBundle, libraryHtml, icsRaw] = await Promise.all([
      fetchWithRetry(OPPS_API, { asJson: true }),
      fetchWithRetry(HOME_BUNDLE_API, { asJson: true }),
      fetchWithRetry(LIBRARY_URL, { asJson: false }),
      fetchWithRetry(ICS_URL, { asJson: false }),
    ]);
    inputs = {
      oppsPayload,
      homeBundle,
      libraryFestivals: extractLibraryFestivals(libraryHtml),
      icsRaw,
    };
  }

  const { files, meta } = generateArtifacts(inputs, { minOpen: 1 });
  const relPaths = Object.keys(files);

  if (opts.check) {
    const drifted = [];
    for (const rel of relPaths) {
      const full = path.join(opts.out, rel);
      const cur = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
      if (cur !== files[rel]) drifted.push(rel);
    }
    if (drifted.length) {
      console.error('DRIFT detected in:', drifted.join(', '));
      process.exit(1);
    }
    console.log(
      `OK: all ${relPaths.length} files match snapshot ${meta.snapshot_sha256_16} (updated ${meta.updated}, open=${meta.opportunities_open}, festivals=${meta.directory_festivals}, ics=${meta.ics_events})`
    );
    return;
  }

  fs.mkdirSync(path.join(opts.out, 'data'), { recursive: true });
  fs.mkdirSync(path.join(opts.out, 'calendar'), { recursive: true });
  for (const rel of relPaths) {
    fs.writeFileSync(path.join(opts.out, rel), files[rel], 'utf8');
  }
  console.log(
    `Synced snapshot=${meta.snapshot_sha256_16} updated=${meta.updated} open=${meta.opportunities_open} featured=${meta.featured_verified} festivals=${meta.directory_festivals} ics=${meta.ics_events}`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[sync] FAILED:', err.message || err);
    process.exit(1);
  });
}
