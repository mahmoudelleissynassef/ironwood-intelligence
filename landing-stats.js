// Landing-page headline figures, filled in from the published data.
//
// The landing page (index.html) used to carry typed-in numbers ("102,946
// listings observed · Aug 2026", "8 markets live") that no run ever updated.
// Now every figure is marked in the HTML and filled in here, from the
// `landing_stats` RPC: totals over iw_published.market_kpis_cache, which each
// run's finisher rewrites. A new run shows on the landing within REFRESH_MS.
//
// Markers in index.html:
//   <x data-live="KEY">fallback</x>     text replaced by values[KEY] (no child tags)
//   <meta data-live-tpl="T" content=…>  content re-rendered from template T ({KEY})
//   <span class="tag …" data-market="country_key">…</span>   Live / Under review
// If the RPC is unreachable the last good figures stay; before the first good
// fetch the HTML's own fallback text is served unchanged.

'use strict';

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://ujhqkirhfmumvvnfvgnz.supabase.co';
// The anon key is public by design (it ships in dashboard.html); landing_stats
// is the one RPC it may call that is not entitlement-gated, and it returns totals only.
const ANON_KEY = process.env.SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVqaHFraXJoZm11bXZ2bmZ2Z256Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzMyMjkzMDYsImV4cCI6MjA4ODgwNTMwNn0.m_RPKmKN_GJgsCKDzuWpsSKHrAMITf5gjw8vOesy3ik';
const REFRESH_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 5000;

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen',
  'eighteen', 'nineteen', 'twenty'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const fmt = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Turn the RPC payload into display strings, or null if it is unusable
// (never print zeros or a broken figure on the public page).
function toValues(stats) {
  if (!stats || typeof stats !== 'object') return null;
  const listings = Number(stats.listings);
  const live = Array.isArray(stats.live) ? stats.live.map((k) => String(k).toLowerCase()) : [];
  const asOf = new Date(stats.as_of);
  if (!(listings > 0) || live.length === 0 || isNaN(asOf)) return null;
  const n = live.length;
  const word = WORDS[n] || String(n);
  return {
    live,
    v: {
      'listings': fmt(listings),
      'listings-k': fmt(Math.round(listings / 1000) * 1000),
      'asof': `${asOf.getUTCDate()} ${MONTHS[asOf.getUTCMonth()]} ${asOf.getUTCFullYear()}`,
      'markets': String(n),
      'markets-2d': String(n).padStart(2, '0'),
      'markets-word': word.charAt(0).toUpperCase() + word.slice(1),
      'markets-word-lc': word,
      'districts': fmt(Number(stats.districts) || 0),
      'cities': fmt(Number(stats.cities) || 0),
    },
  };
}

function render(html, values) {
  if (!values) return html;
  const { v, live } = values;
  const fill = (tpl) => tpl.replace(/\{([a-z0-9-]+)\}/g, (m, k) => (k in v ? v[k] : m));

  // Text-only elements: <tag … data-live="key" …>text</tag>
  html = html.replace(/(<([a-z][a-z0-9]*)\b[^>]*\bdata-live="([a-z0-9-]+)"[^>]*>)([^<]*)(<\/\2>)/gi,
    (m, open, tag, key, text, close) => (key in v ? open + esc(v[key]) + close : m));

  // <meta … data-live-tpl="…" … content="…" …>
  html = html.replace(/<meta\b[^>]*\bdata-live-tpl="([^"]*)"[^>]*>/gi, (tag, tpl) =>
    tag.replace(/\bcontent="[^"]*"/, `content="${esc(fill(tpl.replace(/&quot;/g, '"')))}"`));

  // Coverage tags: published markets read Live; held / unpublished ones Under review.
  html = html.replace(/<span class="tag[^"]*"([^>]*\bdata-market="([a-z]+)"[^>]*)>[^<]*<\/span>/gi,
    (m, attrs, key) => (live.includes(key.toLowerCase())
      ? `<span class="tag live"${attrs}>Live</span>`
      : `<span class="tag built"${attrs}>Under review</span>`));
  return html;
}

function makeLandingStats({ fetchImpl = globalThis.fetch, log = console } = {}) {
  let values = null;
  let fetchedAt = 0;
  let attemptedAt = 0;
  let inflight = null;

  async function refresh() {
    if (inflight) return inflight;
    attemptedAt = Date.now();
    inflight = (async () => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      try {
        const r = await fetchImpl(`${SUPABASE_URL}/rest/v1/rpc/landing_stats`, {
          method: 'POST',
          headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`, 'Content-Type': 'application/json' },
          body: '{}',
          signal: ctrl.signal,
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const next = toValues(await r.json());
        if (!next) throw new Error('unusable payload');
        values = next;
        fetchedAt = Date.now();
      } catch (e) {
        log.error(`landing_stats: ${e.message} (keeping ${values ? 'last good figures' : 'HTML fallback'})`);
      } finally {
        clearTimeout(t);
        inflight = null;
      }
    })();
    return inflight;
  }

  return {
    refresh,
    // Serve immediately with what we have; refresh in the background when stale.
    apply(html) {
      const now = Date.now();
      if (now - fetchedAt > REFRESH_MS && now - attemptedAt > 60 * 1000) refresh();
      return render(html, values);
    },
    start() {
      refresh();
      setInterval(refresh, REFRESH_MS).unref();
    },
  };
}

module.exports = { makeLandingStats, render, toValues };
