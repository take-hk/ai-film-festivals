'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

let mod;
async function load() {
  if (!mod) mod = await import('../scripts/sync.mjs');
  return mod;
}

const sampleInputs = {
  oppsPayload: {
    updated: '2026-12-19',
    items: [
      {
        slug: 'akool-challenge',
        title: 'AKOOL 挑战赛',
        title_en: 'AKOOL AI Film Challenge: $115,000',
        group: '平台活动',
        status: 'open',
        deadline: '2026-12-20',
        deadline_at: '2026-12-20',
        deadline_tz_status: 'timezone_unknown',
        fee: { amount: null, currency: null, fee_status: 'not_verified' },
        verified_at: null,
        date: '2026-12-13',
        url: 'https://www.akool.com/aifilmchallenge',
        detail_url: 'https://take.hk/opportunities/akool-challenge/',
        detail_url_en: 'https://take.hk/en/opportunities/akool-challenge/',
      },
      {
        slug: 'old-stale-fest',
        title: 'Expired Festival',
        title_en: 'Expired Festival',
        group: '影展与电影节',
        status: 'stale',
        deadline: '2026-11-01',
        fee: { amount: 0, currency: 'USD', fee_status: 'verified' },
        url: 'https://example.org/old',
        detail_url_en: 'https://take.hk/en/opportunities/old-stale-fest/',
      },
    ],
  },
  homeBundle: {
    data_updated: '2026-12-19',
    hero_opp: {
      id: 'fest-011',
      name: 'Chroma Awards Season 2',
      status: 'open',
      verified: true,
      deadline_iso: '2027-01-07',
      deadline_display: '2027-01-07 23:45 PT',
      entry_fee: 'Free',
      free: true,
      prize: '$450,000+ combined total',
      prize_usd: 450000,
      location: 'online',
      url: 'https://submit.chromaawards.com/',
      checked_at: '2026-12-15',
    },
    festivals_top6: [],
  },
  libraryFestivals: [
    {
      position: 1,
      slug: 'jiff',
      name: 'Jaipur International Film Festival',
      url_en: 'https://take.hk/en/opportunities/library/jiff/',
      url_zh: 'https://take.hk/opportunities/library/jiff/',
    },
  ],
  icsRaw: [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:akool-challenge@take.hk',
    'DTSTAMP:20261219T123456Z',
    'DTSTART;VALUE=DATE:20261220',
    'SUMMARY:Deadline: AKOOL',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n'),
};

describe('ai-film-festivals sync & red-line guards', () => {
  it('generates deterministic outputs, separates open/stale, and never calls unverified fee Free', async () => {
    const { generateArtifacts } = await load();
    const a1 = generateArtifacts(sampleInputs);
    const a2 = generateArtifacts(sampleInputs);
    assert.equal(a1.files['README.md'], a2.files['README.md']);
    assert.equal(a1.files['calendar/ai-film-festivals.ics'], a2.files['calendar/ai-film-festivals.ics']);

    const md = a1.files['README.md'];
    assert.match(md, /Chroma Awards Season 2/);
    assert.match(md, /AKOOL AI Film Challenge.*TBC \(unverified\)/);
    assert.doesNotMatch(md, /Expired Festival/); // stale excluded from active table
    assert.match(md, /https:\/\/take\.hk\/en\/opportunities\/akool-challenge\//);
    assert.match(md, /https:\/\/take\.hk\/en\/opportunities\/library\/jiff\//);
    assert.match(a1.files['calendar/ai-film-festivals.ics'], /DTSTAMP:20261219T000000Z/);
  });

  it('extracts JSON-LD festival directory cleanly from library HTML', async () => {
    const { extractLibraryFestivals } = await load();
    const html = '<script type="application/ld+json">{"@type":"ItemList","itemListElement":[{"@type":"ListItem","position":2,"item":{"@type":"Event","name":"Kyoto Cinematica","url":"https://take.hk/en/opportunities/library/kyoto/"}}]}</script>';
    const list = extractLibraryFestivals(html);
    assert.equal(list.length, 1);
    assert.equal(list[0].slug, 'kyoto');
    assert.equal(list[0].name, 'Kyoto Cinematica');
  });

  it('blocks red-line leaks (emails, secrets, \u004c\u006f\u0074\u0075\u0073/\u83b2\u82b1/\u5916\u8054/glider\u0039\u0039\u0039\u0039)', async () => {
    const { assertRedLines } = await load();
    for (const bad of [
      { 'README.md': 'Contact user@example.com for details' },
      { 'data/opportunities.json': '{"note":"\u83b2\u82b1项目\u5916\u8054"}' },
      { 'data/opportunities.json': '{"note":"\u004c\u006f\u0074\u0075\u0073 internal"}' },
      { 'data/opportunities.json': '{"repo":"glider\u0039\u0039\u0039\u0039/private"}' },
      { 'README.md': 'AKIAIOSFODNN7EXAMPLE' },
    ]) {
      assert.throws(() => assertRedLines(bad), /Red-line check failed/);
    }
    // RFC 5545 UID in .ics is allowed
    assert.doesNotThrow(() => assertRedLines({ 'calendar/a.ics': 'BEGIN:VEVENT\nUID:abc@take.hk\nEND:VEVENT\n' }));
  });

  it('neutralizes CSV formulas and bad URLs', async () => {
    const { escCsv, safeUrl } = await load();
    assert.equal(escCsv('=HYPERLINK("http://evil")'), `"'=HYPERLINK(""http://evil"")"`);
    assert.equal(safeUrl('javascript:alert(1)'), null);
  });
});
