// parse.js — turn a raw blob of HTTP response headers (or `curl -v` output) into
// a normalized list of { name, rawName, value } header records. Pure ES module,
// zero browser globals, so it imports and runs under node for tests.

// Strip a leading `curl -v` / `curl -i` decoration character from a line.
// curl prints response headers prefixed with "< " and request headers with "> ".
function stripCurlPrefix(line) {
  // "< HTTP/2 429" -> "HTTP/2 429" ; "> GET /x" -> request line (dropped by caller)
  const m = /^\s*([<>*])\s?(.*)$/.exec(line);
  if (m) return { marker: m[1], rest: m[2] };
  return { marker: null, rest: line };
}

// Is this a status line rather than a header? e.g. "HTTP/2 429" or
// "HTTP/1.1 200 OK". We keep the status code around separately.
function parseStatusLine(line) {
  const m = /^HTTP\/[\d.]+\s+(\d{3})(?:\s+(.*))?$/i.exec(line.trim());
  if (!m) return null;
  return { status: Number(m[1]), statusText: (m[2] || '').trim() };
}

/**
 * Parse raw pasted text into structured header records.
 * Accepts:
 *   - plain "Name: value" lines
 *   - curl -v output (lines prefixed with "< ")
 *   - HTTP status lines (extracted into `.status`)
 * Header names are lowercased into `name`; original case kept in `rawName`.
 * Duplicate headers are preserved in order.
 *
 * @param {string} text
 * @returns {{ headers: Array<{name:string,rawName:string,value:string}>,
 *             status: number|null, statusText: string,
 *             map: Object<string,string> }}
 */
export function parseHeaders(text) {
  const headers = [];
  let status = null;
  let statusText = '';

  if (typeof text !== 'string') text = '';

  const lines = text.split(/\r\n|\r|\n/);
  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;

    const { marker, rest } = stripCurlPrefix(rawLine);
    // Drop curl request lines ("> ...") and info lines ("* ...") — we only care
    // about the response. If there was no marker we treat the whole line as-is.
    if (marker === '>' || marker === '*') continue;
    const line = rest;

    const st = parseStatusLine(line);
    if (st) {
      status = st.status;
      statusText = st.statusText;
      continue;
    }

    // A header must contain a colon with a name before it. Guard against pasted
    // URLs / timestamps that also contain colons by requiring a valid token name.
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const rawName = line.slice(0, idx).trim();
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(rawName)) continue;
    const value = line.slice(idx + 1).trim();

    headers.push({ name: rawName.toLowerCase(), rawName, value });
  }

  // Build a convenience map (last value wins, like fetch's Headers, except for
  // Set-Cookie which we don't touch here).
  const map = {};
  for (const h of headers) map[h.name] = h.value;

  return { headers, status, statusText, map };
}

// Known rate-limit header name families, lowercased. Order matters: we prefer
// the more specific/standard names when several are present.
const LIMIT_NAMES = [
  'x-ratelimit-limit',
  'x-rate-limit-limit',
  'ratelimit-limit',
  'x-ratelimit-limit-requests', // OpenAI
];
const REMAINING_NAMES = [
  'x-ratelimit-remaining',
  'x-rate-limit-remaining',
  'ratelimit-remaining',
  'x-ratelimit-remaining-requests', // OpenAI
];
const RESET_NAMES = [
  'x-ratelimit-reset',
  'x-rate-limit-reset',
  'ratelimit-reset',
  'x-ratelimit-reset-requests', // OpenAI (duration string)
];
const USED_NAMES = ['x-ratelimit-used', 'x-rate-limit-used'];

function firstPresent(map, names) {
  for (const n of names) {
    if (n in map) return { name: n, value: map[n] };
  }
  return null;
}

// Parse an integer that may carry stray whitespace. Returns null on failure.
export function toInt(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!/^-?\d+$/.test(s)) return null;
  return Number(s);
}

// A float (some quota headers use fractional token counts).
export function toNum(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

/**
 * Parse an OpenAI-style duration string like "1s", "6m0s", "1h30m", "300ms"
 * into seconds. Returns null if it isn't a duration.
 */
export function parseDuration(v) {
  if (v == null) return null;
  const s = String(v).trim().toLowerCase();
  if (!s) return null;
  // Pure milliseconds e.g. "300ms"
  const ms = /^(\d+(?:\.\d+)?)ms$/.exec(s);
  if (ms) return Number(ms[1]) / 1000;
  const re = /(\d+(?:\.\d+)?)(h|m|s)/g;
  let total = 0;
  let matched = false;
  let m;
  let cursor = 0;
  while ((m = re.exec(s)) !== null) {
    // ensure the whole string is composed of these tokens (no junk between)
    if (m.index !== cursor) return null;
    cursor = re.lastIndex;
    matched = true;
    const n = Number(m[1]);
    if (m[2] === 'h') total += n * 3600;
    else if (m[2] === 'm') total += n * 60;
    else total += n;
  }
  if (!matched || cursor !== s.length) return null;
  return total;
}

/**
 * Interpret a reset value which may be:
 *   - an absolute Unix timestamp in seconds (GitHub, Twitter): large number
 *   - an absolute Unix timestamp in milliseconds: very large number
 *   - a number of seconds until reset (RFC draft `RateLimit-Reset`, Reddit)
 *   - an HTTP-date
 *   - a duration string ("6m0s", OpenAI)
 * `now` is milliseconds since epoch (injectable for tests).
 *
 * @returns {{ kind:string, resetAtMs:number|null, secondsUntil:number|null }}
 */
export function interpretReset(value, now = Date.now()) {
  if (value == null || String(value).trim() === '') {
    return { kind: 'none', resetAtMs: null, secondsUntil: null };
  }
  const raw = String(value).trim();

  // Duration string first (contains a unit letter next to digits).
  if (/[a-z]/i.test(raw) && !/^[A-Za-z]{3},/.test(raw)) {
    const dur = parseDuration(raw);
    if (dur != null) {
      return {
        kind: 'duration',
        resetAtMs: now + dur * 1000,
        secondsUntil: dur,
      };
    }
  }

  const num = toNum(raw);
  if (num != null) {
    // Heuristic: distinguish absolute epoch vs relative seconds.
    // A relative "seconds until reset" is realistically < ~1 year (31,536,000).
    // A Unix timestamp (seconds) for any near date is ~1.7e9. A ms timestamp is ~1.7e12.
    if (num >= 1e12) {
      // milliseconds timestamp
      return { kind: 'epoch-ms', resetAtMs: num, secondsUntil: Math.round((num - now) / 1000) };
    }
    if (num >= 1e9) {
      // seconds timestamp
      const ms = num * 1000;
      return { kind: 'epoch-s', resetAtMs: ms, secondsUntil: Math.round((ms - now) / 1000) };
    }
    // small number → relative seconds-until-reset
    return { kind: 'relative-seconds', resetAtMs: now + num * 1000, secondsUntil: num };
  }

  // HTTP-date (e.g. Retry-After: Wed, 21 Oct 2026 07:28:00 GMT). Real HTTP-dates
  // (and ISO-8601) always contain letters (month/day names, "T"/"Z", "GMT"). We
  // require at least one letter before trusting Date.parse, because V8's
  // Date.parse silently reads bare numeric strings like "2.5" or "5.5.5" as
  // years, which would otherwise yield nonsensical reset times.
  if (/[a-z]/i.test(raw)) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) {
      return { kind: 'http-date', resetAtMs: parsed, secondsUntil: Math.round((parsed - now) / 1000) };
    }
  }

  return { kind: 'unknown', resetAtMs: null, secondsUntil: null };
}

/**
 * Interpret a Retry-After header, which per RFC 7231 is either delta-seconds or
 * an HTTP-date. Returns seconds until retry and an absolute ms timestamp.
 */
export function interpretRetryAfter(value, now = Date.now()) {
  if (value == null || String(value).trim() === '') {
    return { present: false, secondsUntil: null, retryAtMs: null, kind: 'none' };
  }
  const raw = String(value).trim();
  const secs = toInt(raw);
  if (secs != null) {
    return { present: true, secondsUntil: secs, retryAtMs: now + secs * 1000, kind: 'delta-seconds' };
  }
  // Some APIs send a fractional Retry-After (e.g. "1.5"); RFC 7231 mandates an
  // integer, but treat a lone number as delta-seconds rather than a date.
  const frac = toNum(raw);
  if (frac != null) {
    return { present: true, secondsUntil: frac, retryAtMs: now + frac * 1000, kind: 'delta-seconds' };
  }
  // Only trust Date.parse when the value actually looks date-like (has letters):
  // V8's Date.parse would otherwise read bare numeric junk as a bogus year.
  if (/[a-z]/i.test(raw)) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) {
      return {
        present: true,
        secondsUntil: Math.round((parsed - now) / 1000),
        retryAtMs: parsed,
        kind: 'http-date',
      };
    }
  }
  return { present: true, secondsUntil: null, retryAtMs: null, kind: 'unknown' };
}

/**
 * The main analysis entry point. Given raw pasted text, produce a structured
 * summary of the rate-limit state.
 *
 * @param {string} text
 * @param {number} [now] injectable clock in ms since epoch (for tests)
 * @returns {object}
 */
export function analyze(text, now = Date.now()) {
  const parsed = parseHeaders(text);
  const map = parsed.map;

  const limitH = firstPresent(map, LIMIT_NAMES);
  const remainingH = firstPresent(map, REMAINING_NAMES);
  const resetH = firstPresent(map, RESET_NAMES);
  const usedH = firstPresent(map, USED_NAMES);

  // Use toNum (not toInt): some providers report fractional quota values —
  // e.g. Reddit sends x-ratelimit-remaining like "297.0".
  const limit = limitH ? toNum(limitH.value) : null;
  const remaining = remainingH ? toNum(remainingH.value) : null;
  let used = usedH ? toNum(usedH.value) : null;

  // Derive used from limit-remaining if not explicitly present.
  if (used == null && limit != null && remaining != null) {
    used = limit - remaining;
  }

  const reset = resetH ? interpretReset(resetH.value, now) : null;
  const retryAfter = interpretRetryAfter(map['retry-after'], now);

  // Percentage remaining (guard against divide-by-zero / bad data).
  let percentRemaining = null;
  let percentUsed = null;
  if (limit != null && limit > 0 && remaining != null) {
    percentRemaining = clamp((remaining / limit) * 100, 0, 100);
    percentUsed = clamp(100 - percentRemaining, 0, 100);
  } else if (limit != null && limit > 0 && used != null) {
    percentUsed = clamp((used / limit) * 100, 0, 100);
    percentRemaining = clamp(100 - percentUsed, 0, 100);
  }

  const rateLimited =
    parsed.status === 429 ||
    retryAfter.present ||
    (remaining != null && remaining <= 0 && limit != null);

  const hasAnyRateLimitData =
    limit != null || remaining != null || reset != null || used != null || retryAfter.present;

  return {
    status: parsed.status,
    statusText: parsed.statusText,
    headers: parsed.headers,
    headerCount: parsed.headers.length,
    limit,
    remaining,
    used,
    limitHeader: limitH ? limitH.name : null,
    remainingHeader: remainingH ? remainingH.name : null,
    resetHeader: resetH ? resetH.name : null,
    usedHeader: usedH ? usedH.name : null,
    reset,
    retryAfter,
    percentRemaining,
    percentUsed,
    rateLimited,
    hasAnyRateLimitData,
    warnings: buildWarnings({ limit, remaining, used, reset, retryAfter, status: parsed.status }),
  };
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function buildWarnings({ limit, remaining, used, reset, retryAfter, status }) {
  const w = [];
  if (status === 429 && !retryAfter.present) {
    w.push('Got a 429 but no Retry-After header — back off with exponential jitter instead of guessing.');
  }
  if (remaining != null && remaining < 0) {
    w.push('Remaining is negative, which usually means a burst/secondary limit tripped.');
  }
  if (limit != null && remaining != null && used != null && used !== limit - remaining) {
    w.push('Used does not equal Limit − Remaining. This API may count reserved/in-flight requests.');
  }
  if (reset && reset.secondsUntil != null && reset.secondsUntil < 0) {
    w.push('Reset time is in the past — this response is stale, or clocks are skewed.');
  }
  if (remaining != null && limit != null && limit > 0 && remaining / limit <= 0.1 && remaining > 0) {
    w.push('Under 10% of your quota remains. Start throttling before you hit the wall.');
  }
  return w;
}

/**
 * Human-friendly relative time formatter, e.g. "in 4m 12s" / "just now" /
 * "12s ago". Pure — takes seconds (may be negative for past).
 */
export function formatRelative(seconds) {
  if (seconds == null || Number.isNaN(seconds)) return '—';
  const past = seconds < 0;
  let s = Math.abs(Math.round(seconds));
  if (s === 0) return 'just now';
  const parts = [];
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  if (h) parts.push(h + 'h');
  if (m) parts.push(m + 'm');
  if (s || parts.length === 0) parts.push(s + 's');
  const joined = parts.slice(0, 2).join(' ');
  return past ? joined + ' ago' : 'in ' + joined;
}
