#!/usr/bin/env node
/**
 * Live backlink check: verifies canonical https://take.hk/... links emitted
 * in this repository return HTTP 200.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const UA = 'take-hk-link-check/1.0 (+https://github.com/take-hk/ai-film-festivals)';

const opps = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/opportunities.json'), 'utf8'));
const dir = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/festival-directory.json'), 'utf8'));

const urls = [...new Set([
  'https://take.hk/en/opportunities/',
  'https://take.hk/opportunities/',
  'https://take.hk/en/opportunities/library/',
  'https://take.hk/en/opportunities.ics',
  ...opps.items.filter((x) => x.status === 'open').slice(0, 15).map((x) => x.take_url_en),
  ...dir.festivals.slice(0, 15).map((x) => x.url_en),
])];

let failed = 0;
const concurrency = 6;
let idx = 0;

async function worker() {
  while (idx < urls.length) {
    const u = urls[idx++];
    try {
      const res = await fetch(u, { method: 'HEAD', headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(12000) });
      if (res.status !== 200) {
        console.error(`FAIL [${res.status}] ${u}`);
        failed++;
      }
    } catch (err) {
      console.error(`FAIL [ERR] ${u}: ${err.message}`);
      failed++;
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, worker));
if (failed > 0) {
  console.error(`Link check failed: ${failed}/${urls.length} take.hk URLs non-200.`);
  process.exit(1);
}
console.log(`OK: ${urls.length}/${urls.length} sampled take.hk backlinks returned HTTP 200.`);
