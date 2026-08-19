// app.js — thin DOM glue. All parsing/detection logic lives in the pure modules
// it imports. Pasted header text is only ever inserted via textContent, never
// innerHTML, so there is no XSS surface from user input.

import { analyze, formatRelative } from './parse.js';
import { detectProvider, PROVIDERS, getProvider } from './providers.js';
import { HEADERS, RESET_FORMATS, BACKOFF_TIPS } from './reference.js';
import { EXAMPLES } from '../data/examples.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

let countdownTimer = null;
let lastAnalysis = null;

// ── URL hash (deep-linkable pasted headers) ─────────────────────────────────
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('h')) {
    try {
      $('input').value = decodeURIComponent(h.get('h'));
    } catch {
      /* ignore malformed hash */
    }
  }
}
function writeHash(text) {
  const p = new URLSearchParams();
  if (text) p.set('h', encodeURIComponent(text.slice(0, 2000)));
  history.replaceState(null, '', location.pathname + (p.toString() ? '#' + p.toString() : ''));
}

// ── Examples row ────────────────────────────────────────────────────────────
function renderExamples() {
  const box = $('examples');
  box.textContent = '';
  for (const ex of EXAMPLES) {
    const b = el('button', 'chip', ex.label);
    b.type = 'button';
    b.addEventListener('click', () => {
      $('input').value = ex.text;
      run();
    });
    box.appendChild(b);
  }
}

// ── Dashboard rendering ─────────────────────────────────────────────────────
function statCard(label, value, sub, tone) {
  const c = el('div', 'stat' + (tone ? ' ' + tone : ''));
  c.appendChild(el('div', 'stat-label', label));
  c.appendChild(el('div', 'stat-value', value));
  if (sub) c.appendChild(el('div', 'stat-sub', sub));
  return c;
}

function render(a) {
  const out = $('dashboard');
  out.textContent = '';

  if (!a.hasAnyRateLimitData && a.headerCount === 0) {
    out.appendChild(hint('Paste response headers above (or a curl -v dump) to see the dashboard.'));
    return;
  }
  if (!a.hasAnyRateLimitData) {
    out.appendChild(
      hint(
        'No rate-limit headers found in that response. Make sure you included the X-RateLimit-* / RateLimit-* / Retry-After lines.'
      )
    );
    return;
  }

  // Status banner
  const banner = el('div', 'banner ' + (a.rateLimited ? 'banner-bad' : 'banner-good'));
  banner.appendChild(
    el(
      'strong',
      null,
      a.rateLimited ? 'Rate limited' : 'Within limits'
    )
  );
  const bsub = el('span', 'banner-sub');
  if (a.status) bsub.textContent = ` · HTTP ${a.status}${a.statusText ? ' ' + a.statusText : ''}`;
  banner.appendChild(bsub);
  out.appendChild(banner);

  // Quota bar
  if (a.percentUsed != null) {
    const wrap = el('div', 'quota');
    const top = el('div', 'quota-top');
    top.appendChild(el('span', null, `${fmt(a.used)} used of ${fmt(a.limit)}`));
    top.appendChild(el('span', 'quota-pct', `${Math.round(a.percentRemaining)}% left`));
    wrap.appendChild(top);
    const track = el('div', 'bar-track');
    const fill = el('div', 'bar-fill ' + barTone(a.percentRemaining));
    fill.style.width = clampPct(a.percentUsed) + '%';
    track.appendChild(fill);
    wrap.appendChild(track);
    out.appendChild(wrap);
  }

  // Stat grid
  const grid = el('div', 'stat-grid');
  grid.appendChild(statCard('Limit', fmt(a.limit), a.limitHeader || 'not reported'));
  grid.appendChild(
    statCard(
      'Remaining',
      fmt(a.remaining),
      a.remainingHeader || 'not reported',
      a.remaining != null && a.limit && a.remaining / a.limit <= 0.1 ? 'warn' : null
    )
  );
  grid.appendChild(statCard('Used', fmt(a.used), a.usedHeader || 'derived'));

  if (a.reset && a.reset.kind !== 'none') {
    const sub = a.reset.resetAtMs ? new Date(a.reset.resetAtMs).toLocaleString() : a.reset.kind;
    grid.appendChild(
      statCard('Window resets', formatRelative(a.reset.secondsUntil), sub, 'accent')
    );
  }
  if (a.retryAfter.present) {
    grid.appendChild(
      statCard(
        'Retry-After',
        a.retryAfter.secondsUntil != null ? formatRelative(a.retryAfter.secondsUntil) : 'date',
        a.retryAfter.retryAtMs ? new Date(a.retryAfter.retryAtMs).toLocaleString() : a.retryAfter.kind,
        'accent'
      )
    );
  }
  out.appendChild(grid);

  // Warnings
  if (a.warnings.length) {
    const wl = el('ul', 'warnings');
    for (const w of a.warnings) wl.appendChild(el('li', null, w));
    out.appendChild(wl);
  }

  // Provider detection + tips
  renderProvider(out, a);

  // Detected headers list
  const det = el('details', 'raw-headers');
  det.appendChild(el('summary', null, `Parsed headers (${a.headerCount})`));
  const tbl = el('table', 'kv');
  for (const h of a.headers) {
    const tr = el('tr');
    tr.appendChild(el('td', 'kv-k', h.rawName));
    tr.appendChild(el('td', 'kv-v', h.value));
    tbl.appendChild(tr);
  }
  det.appendChild(tbl);
  out.appendChild(det);
}

function renderProvider(out, a) {
  const map = {};
  for (const h of a.headers) map[h.name] = h.value;
  const det = detectProvider(map);
  if (!det.provider) return;
  const p = det.provider;
  const card = el('div', 'provider');
  const head = el('div', 'provider-head');
  head.appendChild(el('span', 'provider-badge', p.name));
  head.appendChild(el('span', 'provider-scheme', p.scheme));
  card.appendChild(head);
  const ul = el('ul', 'tips');
  for (const t of p.tips) ul.appendChild(el('li', null, t));
  card.appendChild(ul);
  const link = el('a', 'provider-docs', 'Official rate-limit docs →');
  link.href = p.docs;
  link.target = '_blank';
  link.rel = 'noopener';
  card.appendChild(link);
  out.appendChild(card);
}

function hint(text) {
  return el('p', 'empty-hint', text);
}

// ── Live countdown: re-render reset/retry relative times every second ────────
function startCountdown() {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    if (!lastAnalysis) return;
    // Recompute against the live clock so the countdown ticks.
    lastAnalysis = analyze($('input').value);
    render(lastAnalysis);
  }, 1000);
}

// ── Main run ────────────────────────────────────────────────────────────────
function run() {
  const text = $('input').value;
  lastAnalysis = analyze(text);
  render(lastAnalysis);
  writeHash(text);
  const ticking = (lastAnalysis.reset && lastAnalysis.reset.secondsUntil != null) || lastAnalysis.retryAfter.present;
  if (ticking) startCountdown();
  else if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

// ── Static reference sections ───────────────────────────────────────────────
function renderReference() {
  const hbox = $('header-ref');
  for (const h of HEADERS) {
    const row = el('div', 'ref-row');
    const nm = el('div', 'ref-name');
    nm.appendChild(el('code', null, h.name));
    if (h.aka) nm.appendChild(el('div', 'ref-aka', 'aka ' + h.aka));
    row.appendChild(nm);
    row.appendChild(el('div', 'ref-desc', h.means));
    hbox.appendChild(row);
  }

  const rbox = $('reset-ref');
  for (const f of RESET_FORMATS) {
    const row = el('div', 'ref-row');
    const nm = el('div', 'ref-name');
    nm.appendChild(el('strong', null, f.kind));
    nm.appendChild(el('code', 'ref-ex', f.example));
    row.appendChild(nm);
    const d = el('div', 'ref-desc');
    d.appendChild(el('div', null, f.detect));
    d.appendChild(el('div', 'ref-used', 'Used by: ' + f.used));
    row.appendChild(d);
    rbox.appendChild(row);
  }

  const bbox = $('backoff-ref');
  for (const t of BACKOFF_TIPS) bbox.appendChild(el('li', null, t));

  const pbox = $('providers-ref');
  for (const p of PROVIDERS) {
    const card = el('div', 'pcard');
    const h = el('div', 'pcard-head');
    h.appendChild(el('span', 'provider-badge', p.name));
    card.appendChild(h);
    card.appendChild(el('div', 'pcard-scheme', p.scheme));
    const ul = el('ul', 'tips');
    for (const t of p.tips) ul.appendChild(el('li', null, t));
    card.appendChild(ul);
    const link = el('a', 'provider-docs', 'Docs →');
    link.href = p.docs;
    link.target = '_blank';
    link.rel = 'noopener';
    card.appendChild(link);
    pbox.appendChild(card);
  }
}

// ── Formatting helpers ──────────────────────────────────────────────────────
function fmt(n) {
  if (n == null) return '—';
  return Number(n).toLocaleString();
}
function clampPct(p) {
  return Math.max(0, Math.min(100, p));
}
function barTone(pctRemaining) {
  if (pctRemaining <= 10) return 'bad';
  if (pctRemaining <= 33) return 'warn';
  return 'good';
}

// ── Boot ────────────────────────────────────────────────────────────────────
function init() {
  renderExamples();
  renderReference();
  readHash();
  $('input').addEventListener('input', run);
  $('clear').addEventListener('click', () => {
    $('input').value = '';
    run();
    $('input').focus();
  });
  run();
}

init();
