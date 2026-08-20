// app.js — thin DOM glue. All parsing/detection logic lives in the pure modules
// it imports. Pasted header text is only ever inserted via textContent, never
// innerHTML, so there is no XSS surface from user input.

import { analyze, formatRelative } from './parse.js';
import { detectProvider, PROVIDERS, getProvider } from './providers.js';
import { HEADERS, RESET_FORMATS, BACKOFF_TIPS, backoffSequence, toMarkdown } from './reference.js';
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

// One bucket = a labeled quota bar + its own remaining/limit/used line.
function bucketCard(b, multi) {
  const wrap = el('div', 'bucket');
  const top = el('div', 'quota-top');
  const left = el('span', 'bucket-left');
  if (multi) left.appendChild(el('span', 'bucket-name', b.name));
  const frac =
    b.remaining != null && b.limit != null
      ? `${fmt(b.remaining)} of ${fmt(b.limit)} left`
      : b.used != null && b.limit != null
      ? `${fmt(b.used)} used of ${fmt(b.limit)}`
      : 'no counts reported';
  left.appendChild(el('span', 'bucket-frac', frac));
  top.appendChild(left);
  if (b.percentRemaining != null) {
    top.appendChild(el('span', 'quota-pct', `${Math.round(b.percentRemaining)}% left`));
  }
  wrap.appendChild(top);
  if (b.percentUsed != null) {
    const track = el('div', 'bar-track');
    const fill = el('div', 'bar-fill ' + barTone(b.percentRemaining));
    fill.style.width = clampPct(b.percentUsed) + '%';
    track.appendChild(fill);
    wrap.appendChild(track);
  }
  return wrap;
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

  // One quota-bar card per named bucket, each tone-colored independently so a
  // healthy request bucket never masks a near-empty token bucket.
  const buckets = a.buckets && a.buckets.length ? a.buckets : [];
  if (buckets.length) {
    const list = el('div', 'buckets');
    const multi = buckets.length > 1;
    for (const b of buckets) {
      list.appendChild(bucketCard(b, multi));
    }
    out.appendChild(list);
  }

  // Reset + Retry-After stat cards (top-level / worst bucket).
  const grid = el('div', 'stat-grid');
  if (a.reset && a.reset.kind !== 'none') {
    const sub = a.reset.resetAtMs ? new Date(a.reset.resetAtMs).toLocaleString() : a.reset.kind;
    const card = statCard('Window resets', formatRelative(a.reset.secondsUntil), sub, 'accent');
    if (a.reset.ambiguous || a.reset.note) {
      const note = el('div', 'stat-note', a.reset.note || 'Reset encoding is ambiguous.');
      if (a.reset.raw) note.title = 'Raw value: ' + a.reset.raw;
      card.appendChild(note);
    }
    grid.appendChild(card);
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
  if (grid.childNodes.length) out.appendChild(grid);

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
  seedPlannerFromAnalysis(lastAnalysis);
  const ticking = (lastAnalysis.reset && lastAnalysis.reset.secondsUntil != null) || lastAnalysis.retryAfter.present;
  if (ticking) startCountdown();
  else if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

// ── Copy / share ────────────────────────────────────────────────────────────
let toastTimer = null;
function showToast(msg) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, 2200);
}
async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
async function copyLink() {
  writeHash($('input').value);
  const ok = await copyText(location.href);
  showToast(ok ? 'Deep link copied to clipboard' : 'Copy failed — select the URL manually');
}
async function copyMarkdown() {
  const md = toMarkdown(lastAnalysis || analyze($('input').value), formatRelative);
  const ok = await copyText(md);
  showToast(ok ? 'Markdown copied — paste it into an issue or Slack' : 'Copy failed');
}

// ── Backoff planner ─────────────────────────────────────────────────────────
function renderPlanner(seedSeconds) {
  const base = Number($('planner-base').value);
  const attempts = Number($('planner-attempts').value);
  const cap = Number($('planner-cap').value);
  const seq = backoffSequence(base, attempts, cap);
  const ol = $('planner-seq');
  ol.textContent = '';
  for (const step of seq) {
    const li = el('li');
    li.appendChild(el('span', 'planner-att', `Retry ${step.attempt}`));
    li.appendChild(el('span', 'planner-ceil', `sleep 0–${round1(step.ceiling)}s`));
    ol.appendChild(li);
  }
  const seedBox = $('planner-seed');
  if (seedSeconds != null && seedSeconds > 0) {
    seedBox.hidden = false;
    seedBox.textContent = `Server suggested waiting ~${Math.round(seedSeconds)}s (from Retry-After / reset) — seeded as the base delay.`;
  } else {
    seedBox.hidden = true;
  }
}
function seedPlannerFromAnalysis(a) {
  if (!a) return;
  let seed = null;
  if (a.retryAfter && a.retryAfter.present && a.retryAfter.secondsUntil != null && a.retryAfter.secondsUntil > 0) {
    seed = a.retryAfter.secondsUntil;
  } else if (a.reset && a.reset.secondsUntil != null && a.reset.secondsUntil > 0) {
    seed = a.reset.secondsUntil;
  }
  if (seed != null) {
    $('planner-base').value = round1(Math.min(seed, 300));
    renderPlanner(seed);
  }
}
function round1(n) {
  return Math.round(n * 10) / 10;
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
  $('copy-link').addEventListener('click', copyLink);
  $('copy-md').addEventListener('click', copyMarkdown);
  for (const id of ['planner-base', 'planner-attempts', 'planner-cap']) {
    $(id).addEventListener('input', () => renderPlanner());
  }
  renderPlanner();
  run();
}

init();
