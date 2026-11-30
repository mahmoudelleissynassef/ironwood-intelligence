'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { render, toValues, makeLandingStats } = require('../landing-stats');

const INDEX = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const STATS = {
  listings: 412345, districts: 3001, cities: 31, run_id: '1',
  as_of: '2026-12-07T19:00:00Z', live: ['egypt', 'kenya', 'morocco', 'nigeria', 'southafrica', 'tunisia'],
};

test('every figure is filled from the stats', () => {
  const out = render(INDEX, toValues(STATS));
  assert.match(out, /<b data-live="listings">412,345<\/b>/);
  assert.match(out, /<time data-live="asof">7 Dec 2026<\/time>/);
  assert.match(out, /<b data-live="districts">3,001<\/b>/);
  assert.match(out, /<b data-live="cities">31<\/b>/);
  assert.match(out, /Coverage — <span data-live="markets">6<\/span> markets live/);
  assert.match(out, /<span data-live="markets-word">Six<\/span> markets are live today/);
  assert.match(out, /COVERAGE · <span data-live="markets-2d">06<\/span> LIVE/);
  assert.match(out, /<span data-live="markets-word-lc">six<\/span> and growing/);
  assert.match(out, /<meta name="description"[^>]*content="[^"]*across six live African markets — built from ~412,000 observed listings\."/);
  assert.match(out, /<meta name="twitter:description"[^>]*content="[^"]*~412,000 observed listings\."/);
  assert.match(out, /<meta property="og:description"[^>]*content="[^"]*across six live African markets\."/);
  // No stale hand-typed figures survive.
  assert.doesNotMatch(out, /102,946|103,000|Aug 2026|4,120|\beight\b/i);
});

test('market tags follow publication: published Live, others Under review', () => {
  const out = render(INDEX, toValues(STATS));
  assert.match(out, /<span class="tag live" data-market="kenya">Live<\/span>/);
  assert.match(out, /<span class="tag built" data-market="uganda">Under review<\/span>/);
  assert.match(out, /<span class="tag built" data-market="ethiopia">Under review<\/span>/);
  const held = render(INDEX, toValues({ ...STATS, live: ['morocco'] }));
  assert.match(held, /<span class="tag built" data-market="egypt">Under review<\/span>/);
  assert.match(held, /<span class="tag live" data-market="morocco">Live<\/span>/);
});

test('unusable payloads never reach the page', () => {
  for (const bad of [null, {}, { ...STATS, listings: 0 }, { ...STATS, live: [] }, { ...STATS, as_of: 'x' }]) {
    assert.strictEqual(toValues(bad), null);
    assert.strictEqual(render(INDEX, toValues(bad)), INDEX);
  }
});

test('a failed refresh keeps the last good figures', async () => {
  let fail = false;
  const fetchImpl = async () => {
    if (fail) throw new Error('down');
    return { ok: true, json: async () => STATS };
  };
  const ls = makeLandingStats({ fetchImpl, log: { error() {} } });
  assert.strictEqual(ls.apply('<b data-live="listings">1</b>'), '<b data-live="listings">1</b>'); // before first fetch: fallback
  await ls.refresh();
  fail = true;
  await ls.refresh();
  assert.strictEqual(ls.apply('<b data-live="listings">1</b>'), '<b data-live="listings">412,345</b>');
});
