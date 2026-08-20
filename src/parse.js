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
 * Parse a composite "used/size" value like Shopify's
 * X-Shopify-Shop-Api-Call-Limit "39/40" (or a GraphQL cost "900/1000") into
 * { used, limit, remaining }. Returns null if it isn't the slash form.
 * Whitespace around the slash and fractional parts are tolerated.
 */
export function parseComposite(v) {
  if (v == null) return null;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(v));
  if (!m) return null;
  const used = Number(m[1]);
  const limit = Number(m[2]);
  return { used, limit, remaining: limit - used };
}

/**
 * Parse the combined IETF single-header RateLimit form, e.g.
 *   "limit=100, remaining=50, reset=60"
 * (draft-ietf-httpapi-ratelimit-headers combined field). Returns an object with
 * whichever of { limit, remaining, reset } were present (as raw string values),
 * or null if the value carries none of them.
 */
export function parseCombinedRateLimit(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s || s.indexOf('=') === -1) return null;
  const out = {};
  const re = /(limit|remaining|reset)\s*=\s*("?)([^",;]+)\2/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    out[m[1].toLowerCase()] = m[3].trim();
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Parse a RateLimit-Policy quota-policy list, e.g. "100;w=60" or
 * "100, 100;w=60" or "10;w=1;burst=1000". Returns the first policy's
 * { quota, window } (window in seconds) or null.
 */
export function parsePolicy(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  // Prefer a policy that carries a window; fall back to the first quota-only one.
  let fallback = null;
  for (const part of s.split(',')) {
    const seg = part.trim();
    if (!seg) continue;
    const bits = seg.split(';').map((b) => b.trim());
    const quota = toNum(bits[0]);
    let window = null;
    for (const b of bits.slice(1)) {
      const wm = /^w\s*=\s*(\d+(?:\.\d+)?)$/i.exec(b);
      if (wm) window = Number(wm[1]);
    }
    if (window != null) return { quota, window };
    if (fallback == null && quota != null) fallback = { quota, window: null };
  }
  return fallback;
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
    return { kind: 'none', resetAtMs: null, secondsUntil: null, raw: null, ambiguous: false, note: null };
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
        raw,
        ambiguous: false,
        note: null,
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
      const stale = num < 1.1e12; // < ~2004-08 in ms → very likely misread
      return {
        kind: 'epoch-ms',
        resetAtMs: num,
        secondsUntil: Math.round((num - now) / 1000),
        raw,
        ambiguous: false,
        note: stale ? 'Interpreted as an epoch in MILLISECONDS, but the resulting date is before 2005 — double-check the unit.' : null,
      };
    }
    if (num >= 1e9) {
      // seconds timestamp — but this is exactly the confusable zone: a value like
      // 1.7e9 is a real timestamp, yet the same magnitude *could* be a huge relative
      // countdown. We commit to epoch-seconds but surface the alternative.
      const ms = num * 1000;
      const altSeconds = num; // if this were relative-seconds instead
      const stale = ms < 1.1e12; // resolves before ~2004 → likely not a real reset
      return {
        kind: 'epoch-s',
        resetAtMs: ms,
        secondsUntil: Math.round((ms - now) / 1000),
        raw,
        ambiguous: true,
        alt: { kind: 'relative-seconds', secondsUntil: altSeconds },
        note: stale
          ? 'Interpreted as epoch SECONDS, but that resolves to before 2005 — this is probably a stale or bogus value.'
          : 'Interpreted as an absolute epoch in seconds. Could theoretically be a (very large) seconds-until-reset countdown instead.',
      };
    }
    // small number → relative seconds-until-reset
    return {
      kind: 'relative-seconds',
      resetAtMs: now + num * 1000,
      secondsUntil: num,
      raw,
      ambiguous: false,
      note: null,
    };
  }

  // HTTP-date (e.g. Retry-After: Wed, 21 Oct 2026 07:28:00 GMT). Real HTTP-dates
  // (and ISO-8601) always contain letters (month/day names, "T"/"Z", "GMT"). We
  // require at least one letter before trusting Date.parse, because V8's
  // Date.parse silently reads bare numeric strings like "2.5" or "5.5.5" as
  // years, which would otherwise yield nonsensical reset times.
  if (/[a-z]/i.test(raw)) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) {
      return { kind: 'http-date', resetAtMs: parsed, secondsUntil: Math.round((parsed - now) / 1000), raw, ambiguous: false, note: null };
    }
  }

  return { kind: 'unknown', resetAtMs: null, secondsUntil: null, raw, ambiguous: false, note: null };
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

// Suffix families for paired/named buckets. OpenAI splits requests vs tokens;
// the same pattern is used to name any -<suffix> bucket found.
const BUCKET_SUFFIXES = ['requests', 'tokens', 'read', 'write', 'graphql', 'search', 'core'];

function makeBucket({ name, limit, remaining, used, resetRaw }, now) {
  let l = limit != null ? toNum(String(limit)) : null;
  let r = remaining != null ? toNum(String(remaining)) : null;
  let u = used != null ? toNum(String(used)) : null;
  if (u == null && l != null && r != null) u = l - r;
  if (r == null && l != null && u != null) r = l - u;

  let percentRemaining = null;
  let percentUsed = null;
  if (l != null && l > 0 && r != null) {
    percentRemaining = clamp((r / l) * 100, 0, 100);
    percentUsed = clamp(100 - percentRemaining, 0, 100);
  } else if (l != null && l > 0 && u != null) {
    percentUsed = clamp((u / l) * 100, 0, 100);
    percentRemaining = clamp(100 - percentUsed, 0, 100);
  }

  const reset = resetRaw != null ? interpretReset(resetRaw, now) : null;
  return { name, limit: l, remaining: r, used: u, reset, percentRemaining, percentUsed };
}

/**
 * Build an ordered array of named quota buckets from a header map. Detects:
 *   - OpenAI-style suffixed families (x-ratelimit-*-requests / -tokens)
 *   - Shopify composite "used/size" (x-shopify-shop-api-call-limit)
 *   - Combined IETF single header (RateLimit: limit=..,remaining=..,reset=..)
 *   - a single generic bucket from the classic scalar headers
 * Each bucket is independent so the UI can render + tone-color one card each.
 */
export function buildBuckets(map, now = Date.now()) {
  const buckets = [];

  // 1. OpenAI-style suffixed families: x-ratelimit-<field>-<suffix>, e.g.
  //    x-ratelimit-limit-requests / -remaining-tokens.
  const suffixSeen = new Set();
  for (const key of Object.keys(map)) {
    const m = /^x-ratelimit-(limit|remaining|used|reset)-([a-z]+)$/.exec(key);
    if (m) suffixSeen.add(m[2]);
  }
  const orderedSuffixes = [
    ...BUCKET_SUFFIXES.filter((s) => suffixSeen.has(s)),
    ...[...suffixSeen].filter((s) => !BUCKET_SUFFIXES.includes(s)),
  ];
  for (const suf of orderedSuffixes) {
    buckets.push(
      makeBucket(
        {
          name: suf,
          limit: map[`x-ratelimit-limit-${suf}`],
          remaining: map[`x-ratelimit-remaining-${suf}`],
          used: map[`x-ratelimit-used-${suf}`],
          resetRaw: map[`x-ratelimit-reset-${suf}`],
        },
        now
      )
    );
  }

  // 1b. Anthropic-style prefixed families: <vendor>-ratelimit-<family>-<field>,
  //     e.g. anthropic-ratelimit-input-tokens-remaining. Family names may contain
  //     hyphens (input-tokens, output-tokens) so we match on the trailing field.
  const familySeen = new Map(); // family -> vendor prefix
  for (const key of Object.keys(map)) {
    const m = /^([a-z0-9]+)-ratelimit-(.+)-(limit|remaining|used|reset)$/.exec(key);
    if (m && m[1] !== 'x') {
      if (!familySeen.has(m[2])) familySeen.set(m[2], m[1]);
    }
  }
  for (const [family, vendor] of familySeen) {
    // A shared "-reset" (e.g. anthropic-ratelimit-tokens-reset) may live under a
    // sibling family; fall back to it when this family has none of its own.
    const resetRaw =
      map[`${vendor}-ratelimit-${family}-reset`] != null
        ? map[`${vendor}-ratelimit-${family}-reset`]
        : map[`${vendor}-ratelimit-tokens-reset`];
    buckets.push(
      makeBucket(
        {
          name: family,
          limit: map[`${vendor}-ratelimit-${family}-limit`],
          remaining: map[`${vendor}-ratelimit-${family}-remaining`],
          used: map[`${vendor}-ratelimit-${family}-used`],
          resetRaw,
        },
        now
      )
    );
  }

  // 2. Shopify REST composite "used/size".
  const shopComposite = parseComposite(map['x-shopify-shop-api-call-limit']);
  if (shopComposite) {
    buckets.push(
      makeBucket(
        { name: 'REST call bucket', limit: shopComposite.limit, remaining: shopComposite.remaining, used: shopComposite.used, resetRaw: null },
        now
      )
    );
  }
  // Shopify GraphQL cost, also a composite in a custom header if pasted.
  const gqlComposite = parseComposite(map['x-shopify-api-call-limit']);
  if (gqlComposite && !shopComposite) {
    buckets.push(
      makeBucket({ name: 'GraphQL cost', limit: gqlComposite.limit, remaining: gqlComposite.remaining, used: gqlComposite.used, resetRaw: null }, now)
    );
  }

  // 3. Combined IETF single header form.
  const combined = parseCombinedRateLimit(map['ratelimit']);
  if (combined) {
    buckets.push(
      makeBucket({ name: 'RateLimit', limit: combined.limit, remaining: combined.remaining, used: null, resetRaw: combined.reset }, now)
    );
  }

  // 4. Classic single scalar bucket (only if nothing scalar was consumed above
  //    already and the plain headers exist).
  const scalarLimitNames = LIMIT_NAMES.filter((n) => !/-requests$|-tokens$/.test(n));
  const scalarRemainingNames = REMAINING_NAMES.filter((n) => !/-requests$|-tokens$/.test(n));
  const scalarResetNames = RESET_NAMES.filter((n) => !/-requests$|-tokens$/.test(n));
  const limitH = firstPresent(map, scalarLimitNames);
  const remainingH = firstPresent(map, scalarRemainingNames);
  const resetH = firstPresent(map, scalarResetNames);
  const usedH = firstPresent(map, USED_NAMES);
  // When the combined IETF `RateLimit:` header already produced a bucket, the only
  // scalar names that would fire here are the un-prefixed `ratelimit-*` fields —
  // which are the *same* standard restated. Skip them so we don't emit a duplicate
  // bucket for one quota. A distinct `x-ratelimit-*` vendor bucket is still kept.
  const scalarIsRedundantWithCombined =
    combined &&
    (!limitH || limitH.name === 'ratelimit-limit') &&
    (!remainingH || remainingH.name === 'ratelimit-remaining') &&
    (!resetH || resetH.name === 'ratelimit-reset') &&
    !usedH;
  if ((limitH || remainingH || usedH || resetH) && !scalarIsRedundantWithCombined) {
    buckets.push(
      makeBucket(
        {
          name: 'requests',
          limit: limitH ? limitH.value : null,
          remaining: remainingH ? remainingH.value : null,
          used: usedH ? usedH.value : null,
          resetRaw: resetH ? resetH.value : null,
        },
        now
      )
    );
  }

  // Drop orphan buckets that carry no quota numbers at all (e.g. a lone shared
  // "-reset" header that isn't paired with its own limit/remaining/used). We keep
  // its reset by donating it to any sibling that lacks one.
  const orphans = buckets.filter((b) => b.limit == null && b.remaining == null && b.used == null);
  const real = buckets.filter((b) => !(b.limit == null && b.remaining == null && b.used == null));
  for (const o of orphans) {
    if (!o.reset) continue;
    for (const b of real) {
      if (!b.reset || b.reset.kind === 'none') {
        b.reset = o.reset;
      }
    }
  }

  return real.length ? real : buckets;
}

// Pick the "tightest" (worst) bucket: lowest percentRemaining wins; buckets with
// a known percentage rank ahead of those without.
function worstBucket(buckets) {
  let worst = null;
  for (const b of buckets) {
    if (worst == null) {
      worst = b;
      continue;
    }
    const bp = b.percentRemaining;
    const wp = worst.percentRemaining;
    if (bp == null) continue;
    if (wp == null || bp < wp) worst = b;
  }
  return worst;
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

  const buckets = buildBuckets(map, now);

  const limitH = firstPresent(map, LIMIT_NAMES);
  const remainingH = firstPresent(map, REMAINING_NAMES);
  const resetH = firstPresent(map, RESET_NAMES);
  const usedH = firstPresent(map, USED_NAMES);

  // Back-compat top-level summary: drive it off the *worst* bucket so single-value
  // consumers and the banner reflect the bucket actually about to 429 you, not a
  // healthy sibling. Fall back to the classic firstPresent scalars when no bucket
  // carried the field (keeps existing single-bucket tests/deep-links unchanged).
  const worst = worstBucket(buckets);

  // Use toNum (not toInt): some providers report fractional quota values —
  // e.g. Reddit sends x-ratelimit-remaining like "297.0".
  let limit = worst && worst.limit != null ? worst.limit : limitH ? toNum(limitH.value) : null;
  let remaining = worst && worst.remaining != null ? worst.remaining : remainingH ? toNum(remainingH.value) : null;
  let used = worst && worst.used != null ? worst.used : usedH ? toNum(usedH.value) : null;

  // Derive used from limit-remaining if not explicitly present.
  if (used == null && limit != null && remaining != null) {
    used = limit - remaining;
  }

  const reset =
    worst && worst.reset && worst.reset.kind !== 'none'
      ? worst.reset
      : resetH
      ? interpretReset(resetH.value, now)
      : null;
  const retryAfter = interpretRetryAfter(map['retry-after'], now);

  // Percentage remaining (guard against divide-by-zero / bad data).
  let percentRemaining = null;
  let percentUsed = null;
  if (worst && worst.percentRemaining != null) {
    percentRemaining = worst.percentRemaining;
    percentUsed = worst.percentUsed;
  } else if (limit != null && limit > 0 && remaining != null) {
    percentRemaining = clamp((remaining / limit) * 100, 0, 100);
    percentUsed = clamp(100 - percentRemaining, 0, 100);
  } else if (limit != null && limit > 0 && used != null) {
    percentUsed = clamp((used / limit) * 100, 0, 100);
    percentRemaining = clamp(100 - percentUsed, 0, 100);
  }

  const rateLimited =
    parsed.status === 429 ||
    retryAfter.present ||
    (remaining != null && remaining <= 0 && limit != null) ||
    buckets.some((b) => b.limit != null && b.remaining != null && b.remaining <= 0);

  const hasAnyRateLimitData =
    limit != null || remaining != null || reset != null || used != null || retryAfter.present || buckets.length > 0;

  return {
    status: parsed.status,
    statusText: parsed.statusText,
    headers: parsed.headers,
    headerCount: parsed.headers.length,
    buckets,
    multiBucket: buckets.length > 1,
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
    warnings: buildWarnings({ limit, remaining, used, reset, retryAfter, status: parsed.status, buckets }),
  };
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function buildWarnings({ limit, remaining, used, reset, retryAfter, status, buckets }) {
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
  // Multi-bucket: call out a sibling bucket that is the real bottleneck, so a
  // healthy request bucket does not hide a near-empty token bucket.
  if (Array.isArray(buckets) && buckets.length > 1) {
    for (const b of buckets) {
      if (b.percentRemaining != null && b.percentRemaining <= 10 && b.remaining > 0) {
        w.push(`The "${b.name}" bucket is under 10% (${fmtBucketFrac(b)}) — it will 429 you before the others do.`);
      } else if (b.remaining != null && b.limit != null && b.remaining <= 0) {
        w.push(`The "${b.name}" bucket is exhausted (${fmtBucketFrac(b)}). Requests will 429 until it resets.`);
      }
    }
  }
  return w;
}

function fmtBucketFrac(b) {
  if (b.remaining != null && b.limit != null) return `${b.remaining}/${b.limit}`;
  if (b.used != null && b.limit != null) return `${b.used}/${b.limit} used`;
  return b.name;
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
