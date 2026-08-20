import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseHeaders,
  toInt,
  toNum,
  parseDuration,
  parseComposite,
  parseCombinedRateLimit,
  parsePolicy,
  buildBuckets,
  interpretReset,
  interpretRetryAfter,
  analyze,
  formatRelative,
} from '../src/parse.js';

// Fixed clock for deterministic reset math: 2024-01-01T00:00:00Z
const NOW = 1704067200000;

test('parseHeaders splits basic Name: value lines', () => {
  const r = parseHeaders('X-RateLimit-Limit: 5000\nX-RateLimit-Remaining: 10');
  assert.equal(r.headers.length, 2);
  assert.equal(r.map['x-ratelimit-limit'], '5000');
  assert.equal(r.map['x-ratelimit-remaining'], '10');
});

test('parseHeaders lowercases name but keeps rawName', () => {
  const r = parseHeaders('X-RateLimit-Limit: 5000');
  assert.equal(r.headers[0].name, 'x-ratelimit-limit');
  assert.equal(r.headers[0].rawName, 'X-RateLimit-Limit');
});

test('parseHeaders extracts HTTP status line', () => {
  const r = parseHeaders('HTTP/2 429\nx-ratelimit-remaining: 0');
  assert.equal(r.status, 429);
  assert.equal(r.headers.length, 1);
});

test('parseHeaders extracts HTTP/1.1 status with reason text', () => {
  const r = parseHeaders('HTTP/1.1 429 Too Many Requests\nretry-after: 5');
  assert.equal(r.status, 429);
  assert.equal(r.statusText, 'Too Many Requests');
});

test('parseHeaders handles curl -v response prefix "< "', () => {
  const r = parseHeaders('< HTTP/2 200\n< x-ratelimit-limit: 60\n> GET / HTTP/2\n> host: x');
  assert.equal(r.status, 200);
  assert.equal(r.map['x-ratelimit-limit'], '60');
  // request lines ("> ...") are dropped
  assert.equal(r.headers.length, 1);
});

test('parseHeaders drops curl info lines "* ..."', () => {
  const r = parseHeaders('* Connected to host\n< x-ratelimit-limit: 1');
  assert.equal(r.headers.length, 1);
});

test('parseHeaders ignores lines with no colon', () => {
  const r = parseHeaders('this is not a header\nx-ratelimit-limit: 5');
  assert.equal(r.headers.length, 1);
});

test('parseHeaders ignores invalid header token names (spaces in name)', () => {
  const r = parseHeaders('GET /path HTTP/1.1: value\nx-ratelimit-limit: 5');
  // "GET /path HTTP/1.1" contains spaces → not a valid token, so it is dropped
  assert.equal(r.headers.length, 1);
  assert.equal(r.headers[0].name, 'x-ratelimit-limit');
});

test('parseHeaders preserves duplicate headers in order but map is last-wins', () => {
  const r = parseHeaders('x-foo: a\nx-foo: b');
  assert.equal(r.headers.length, 2);
  assert.equal(r.map['x-foo'], 'b');
});

test('parseHeaders handles CRLF line endings', () => {
  const r = parseHeaders('x-ratelimit-limit: 5\r\nx-ratelimit-remaining: 2\r\n');
  assert.equal(r.headers.length, 2);
});

test('parseHeaders tolerates non-string input', () => {
  const r = parseHeaders(null);
  assert.equal(r.headers.length, 0);
  assert.equal(r.status, null);
});

test('parseHeaders keeps colons inside values (timestamps)', () => {
  const r = parseHeaders('retry-after: Wed, 21 Oct 2026 07:28:00 GMT');
  assert.equal(r.map['retry-after'], 'Wed, 21 Oct 2026 07:28:00 GMT');
});

test('toInt parses clean integers and rejects junk', () => {
  assert.equal(toInt('42'), 42);
  assert.equal(toInt(' 42 '), 42);
  assert.equal(toInt('42.5'), null);
  assert.equal(toInt('abc'), null);
  assert.equal(toInt(null), null);
});

test('toNum parses floats', () => {
  assert.equal(toNum('297.0'), 297);
  assert.equal(toNum('42'), 42);
  assert.equal(toNum('nope'), null);
});

test('parseDuration handles OpenAI-style compound durations', () => {
  assert.equal(parseDuration('6m0s'), 360);
  assert.equal(parseDuration('1h30m'), 5400);
  assert.equal(parseDuration('1s'), 1);
  assert.equal(parseDuration('300ms'), 0.3);
});

test('parseDuration rejects non-duration strings', () => {
  assert.equal(parseDuration('hello'), null);
  assert.equal(parseDuration('12'), null); // no unit
  assert.equal(parseDuration('6m junk'), null);
  assert.equal(parseDuration(''), null);
});

test('interpretReset detects absolute epoch seconds', () => {
  const r = interpretReset('1704067260', NOW); // 60s after NOW
  assert.equal(r.kind, 'epoch-s');
  assert.equal(r.secondsUntil, 60);
  assert.equal(r.resetAtMs, 1704067260000);
});

test('interpretReset detects millisecond epoch', () => {
  const r = interpretReset('1704067260000', NOW);
  assert.equal(r.kind, 'epoch-ms');
  assert.equal(r.secondsUntil, 60);
});

test('interpretReset detects relative seconds for small numbers', () => {
  const r = interpretReset('240', NOW);
  assert.equal(r.kind, 'relative-seconds');
  assert.equal(r.secondsUntil, 240);
  assert.equal(r.resetAtMs, NOW + 240000);
});

test('interpretReset detects duration strings', () => {
  const r = interpretReset('6m0s', NOW);
  assert.equal(r.kind, 'duration');
  assert.equal(r.secondsUntil, 360);
});

test('interpretReset detects HTTP-date', () => {
  const r = interpretReset('Wed, 21 Oct 2026 07:28:00 GMT', NOW);
  assert.equal(r.kind, 'http-date');
  assert.ok(r.resetAtMs > NOW);
});

test('interpretReset returns none for empty', () => {
  assert.equal(interpretReset('', NOW).kind, 'none');
  assert.equal(interpretReset(null, NOW).kind, 'none');
});

test('interpretReset returns unknown for garbage', () => {
  assert.equal(interpretReset('%%%', NOW).kind, 'unknown');
});

test('interpretRetryAfter parses delta-seconds', () => {
  const r = interpretRetryAfter('5', NOW);
  assert.equal(r.present, true);
  assert.equal(r.kind, 'delta-seconds');
  assert.equal(r.secondsUntil, 5);
  assert.equal(r.retryAtMs, NOW + 5000);
});

test('interpretRetryAfter parses HTTP-date form', () => {
  const r = interpretRetryAfter('Wed, 21 Oct 2026 07:28:00 GMT', NOW);
  assert.equal(r.present, true);
  assert.equal(r.kind, 'http-date');
});

test('interpretRetryAfter absent when missing', () => {
  const r = interpretRetryAfter(undefined, NOW);
  assert.equal(r.present, false);
});

test('analyze computes percentages and used from limit-remaining', () => {
  const a = analyze('x-ratelimit-limit: 100\nx-ratelimit-remaining: 25', NOW);
  assert.equal(a.limit, 100);
  assert.equal(a.remaining, 25);
  assert.equal(a.used, 75);
  assert.equal(a.percentRemaining, 25);
  assert.equal(a.percentUsed, 75);
});

test('analyze flags rateLimited when remaining is 0 and limit present', () => {
  const a = analyze('x-ratelimit-limit: 100\nx-ratelimit-remaining: 0', NOW);
  assert.equal(a.rateLimited, true);
});

test('analyze flags rateLimited on 429 status', () => {
  const a = analyze('HTTP/2 429\ncontent-type: application/json', NOW);
  assert.equal(a.rateLimited, true);
});

test('analyze flags rateLimited when Retry-After present', () => {
  const a = analyze('HTTP/1.1 200 OK\nretry-after: 10', NOW);
  assert.equal(a.rateLimited, true);
  assert.equal(a.retryAfter.secondsUntil, 10);
});

test('analyze uses hyphenated x-rate-limit-* (Twitter) names', () => {
  const a = analyze('x-rate-limit-limit: 900\nx-rate-limit-remaining: 12\nx-rate-limit-reset: 1704067260', NOW);
  assert.equal(a.limit, 900);
  assert.equal(a.remaining, 12);
  assert.equal(a.reset.kind, 'epoch-s');
});

test('analyze reads OpenAI request-bucket headers', () => {
  const a = analyze('x-ratelimit-limit-requests: 3500\nx-ratelimit-remaining-requests: 3480\nx-ratelimit-reset-requests: 6m0s', NOW);
  assert.equal(a.limit, 3500);
  assert.equal(a.remaining, 3480);
  assert.equal(a.reset.kind, 'duration');
  assert.equal(a.reset.secondsUntil, 360);
});

test('analyze reads un-prefixed RateLimit-* (IETF draft)', () => {
  const a = analyze('ratelimit-limit: 100\nratelimit-remaining: 42\nratelimit-reset: 30', NOW);
  assert.equal(a.limit, 100);
  assert.equal(a.remaining, 42);
  assert.equal(a.reset.kind, 'relative-seconds');
});

test('analyze hasAnyRateLimitData false for irrelevant headers', () => {
  const a = analyze('content-type: application/json\nserver: nginx', NOW);
  assert.equal(a.hasAnyRateLimitData, false);
});

test('analyze warns when 429 but no Retry-After', () => {
  const a = analyze('HTTP/2 429\nx-ratelimit-remaining: 0\nx-ratelimit-limit: 100', NOW);
  assert.ok(a.warnings.some((w) => /no Retry-After/i.test(w)));
});

test('analyze warns when under 10% quota remains', () => {
  const a = analyze('x-ratelimit-limit: 100\nx-ratelimit-remaining: 5', NOW);
  assert.ok(a.warnings.some((w) => /10%/.test(w)));
});

test('analyze warns when used != limit - remaining', () => {
  const a = analyze('x-ratelimit-limit: 100\nx-ratelimit-remaining: 40\nx-ratelimit-used: 55', NOW);
  assert.ok(a.warnings.some((w) => /reserved\/in-flight/i.test(w)));
});

test('analyze warns on stale reset in the past', () => {
  const a = analyze('x-ratelimit-limit: 100\nx-ratelimit-remaining: 0\nx-ratelimit-reset: 1704067140', NOW); // 60s before NOW
  assert.ok(a.warnings.some((w) => /past/i.test(w)));
});

test('analyze guards against divide by zero when limit is 0', () => {
  const a = analyze('x-ratelimit-limit: 0\nx-ratelimit-remaining: 0', NOW);
  assert.equal(a.percentRemaining, null);
});

test('analyze parses full GitHub 429 blob', () => {
  const blob = `HTTP/2 429
server: GitHub.com
x-github-request-id: 8B4A:1F2C
x-ratelimit-limit: 5000
x-ratelimit-remaining: 0
x-ratelimit-used: 5000
x-ratelimit-reset: 1704070800`;
  const a = analyze(blob, NOW);
  assert.equal(a.status, 429);
  assert.equal(a.limit, 5000);
  assert.equal(a.remaining, 0);
  assert.equal(a.used, 5000);
  assert.equal(a.reset.kind, 'epoch-s');
  assert.equal(a.rateLimited, true);
});

test('formatRelative renders future and past', () => {
  assert.equal(formatRelative(0), 'just now');
  assert.equal(formatRelative(45), 'in 45s');
  assert.equal(formatRelative(90), 'in 1m 30s');
  assert.equal(formatRelative(3661), 'in 1h 1m');
  assert.equal(formatRelative(-30), '30s ago');
  assert.equal(formatRelative(null), '—');
});

test('analyze percent from used when remaining absent', () => {
  const a = analyze('x-ratelimit-limit: 200\nx-ratelimit-used: 50', NOW);
  assert.equal(a.percentUsed, 25);
  assert.equal(a.percentRemaining, 75);
});

// ── Adversarial regression tests (added in QA) ───────────────────────────────

test('interpretRetryAfter rejects bare numeric junk instead of parsing as a date', () => {
  // Regression: V8 Date.parse("2.5") returns a bogus year-2005 timestamp.
  const r = interpretRetryAfter('2.5', NOW);
  assert.equal(r.kind, 'delta-seconds');
  assert.equal(r.secondsUntil, 2.5);
  assert.equal(r.retryAtMs, NOW + 2500);
});

test('interpretRetryAfter returns unknown for dotted numeric garbage', () => {
  // "5.5.5" must NOT be silently parsed as a date.
  const r = interpretRetryAfter('5.5.5', NOW);
  assert.equal(r.kind, 'unknown');
  assert.equal(r.secondsUntil, null);
  assert.equal(r.retryAtMs, null);
});

test('interpretReset does not misread dotted numeric junk as an HTTP-date', () => {
  const r = interpretReset('5.5.5', NOW);
  assert.equal(r.kind, 'unknown');
  assert.equal(r.resetAtMs, null);
});

test('interpretReset treats a lone fractional value as relative seconds, not a date', () => {
  const r = interpretReset('2.5', NOW);
  assert.equal(r.kind, 'relative-seconds');
  assert.equal(r.secondsUntil, 2.5);
});

test('interpretReset still parses genuine HTTP-dates and ISO strings', () => {
  assert.equal(interpretReset('Wed, 21 Oct 2026 07:28:00 GMT', NOW).kind, 'http-date');
  assert.equal(interpretReset('2026-10-21T07:28:00Z', NOW).kind, 'http-date');
});

test('interpretReset boundary: 1e9 is epoch-s, one below is relative', () => {
  assert.equal(interpretReset('1000000000', NOW).kind, 'epoch-s');
  assert.equal(interpretReset('999999999', NOW).kind, 'relative-seconds');
});

test('parseDuration rejects a leading dot and unknown units', () => {
  assert.equal(parseDuration('.5s'), null);
  assert.equal(parseDuration('1x2s'), null);
  assert.equal(parseDuration('m'), null);
});

test('analyze survives huge pasted input without hanging', () => {
  const big = 'x-ratelimit-limit: 100\n'.repeat(20000);
  const a = analyze(big, NOW);
  assert.equal(a.headerCount, 20000);
  assert.equal(a.limit, 100);
});

test('analyze ignores unicode / non-token header names but keeps valid ones', () => {
  const a = analyze('x-ratelimit-limit: 100\n\u{1F4A5}emoji: v\nx-ratelimit-remaining: 5', NOW);
  assert.equal(a.limit, 100);
  assert.equal(a.remaining, 5);
});

test('analyze warns on negative remaining even without a limit header', () => {
  // A burst/secondary limit can report negative remaining with no limit present.
  const a = analyze('x-ratelimit-remaining: -5', NOW);
  assert.equal(a.remaining, -5);
  assert.ok(a.warnings.some((w) => /negative/i.test(w)));
});

test('analyze accepts fractional remaining (Reddit sends "297.0")', () => {
  const a = analyze('x-ratelimit-used: 3\nx-ratelimit-remaining: 297.0\nx-ratelimit-reset: 240', NOW);
  assert.equal(a.remaining, 297);
  assert.equal(a.used, 3);
});

test('analyze on empty input reports no data and does not throw', () => {
  const a = analyze('', NOW);
  assert.equal(a.hasAnyRateLimitData, false);
  assert.equal(a.headerCount, 0);
  assert.deepEqual(a.warnings, []);
});

// ── v1.1: composite "used/size" parsing ──────────────────────────────────────

test('parseComposite splits "39/40" into used/limit/remaining', () => {
  const c = parseComposite('39/40');
  assert.deepEqual(c, { used: 39, limit: 40, remaining: 1 });
});

test('parseComposite tolerates whitespace and fractional cost values', () => {
  assert.deepEqual(parseComposite(' 900 / 1000 '), { used: 900, limit: 1000, remaining: 100 });
  assert.deepEqual(parseComposite('12.5/40'), { used: 12.5, limit: 40, remaining: 27.5 });
});

test('parseComposite rejects non-slash values', () => {
  assert.equal(parseComposite('40'), null);
  assert.equal(parseComposite('a/b'), null);
  assert.equal(parseComposite(null), null);
  assert.equal(parseComposite('1/2/3'), null);
});

// ── v1.1: combined IETF single-header form ────────────────────────────────────

test('parseCombinedRateLimit parses "limit=100, remaining=50, reset=60"', () => {
  const c = parseCombinedRateLimit('limit=100, remaining=50, reset=60');
  assert.deepEqual(c, { limit: '100', remaining: '50', reset: '60' });
});

test('parseCombinedRateLimit tolerates quotes, spacing and ordering', () => {
  const c = parseCombinedRateLimit('remaining="0" ; limit="1000"');
  assert.equal(c.limit, '1000');
  assert.equal(c.remaining, '0');
});

test('parseCombinedRateLimit returns null when it carries no known keys', () => {
  assert.equal(parseCombinedRateLimit('foo=bar'), null);
  assert.equal(parseCombinedRateLimit('100'), null);
  assert.equal(parseCombinedRateLimit(null), null);
});

test('parsePolicy extracts quota and window from "100;w=60"', () => {
  assert.deepEqual(parsePolicy('100;w=60'), { quota: 100, window: 60 });
});

test('parsePolicy handles a comma list and picks a windowed policy', () => {
  const p = parsePolicy('100, 100;w=60');
  assert.equal(p.window, 60);
});

test('parsePolicy returns null on empty', () => {
  assert.equal(parsePolicy(''), null);
  assert.equal(parsePolicy(null), null);
});

// ── v1.1: multi-bucket rendering ──────────────────────────────────────────────

test('buildBuckets returns both OpenAI buckets, each with its own percentage', () => {
  const map = parseHeaders(`x-ratelimit-limit-requests: 3500
x-ratelimit-remaining-requests: 3480
x-ratelimit-reset-requests: 1s
x-ratelimit-limit-tokens: 90000
x-ratelimit-remaining-tokens: 1200
x-ratelimit-reset-tokens: 6m0s`).map;
  const buckets = buildBuckets(map, NOW);
  assert.equal(buckets.length, 2);
  const req = buckets.find((b) => b.name === 'requests');
  const tok = buckets.find((b) => b.name === 'tokens');
  assert.equal(req.remaining, 3480);
  assert.equal(tok.remaining, 1200);
  assert.ok(req.percentRemaining > 98);
  assert.ok(tok.percentRemaining < 5);
});

test('analyze summary reflects the WORST bucket (OpenAI token bucket about to 429)', () => {
  // Regression for the biggest gap: the requests bucket is a healthy 3480/3500,
  // but the token bucket at 1200/90000 is the one about to 429 you.
  const a = analyze(`x-ratelimit-limit-requests: 3500
x-ratelimit-remaining-requests: 3480
x-ratelimit-reset-requests: 1s
x-ratelimit-limit-tokens: 90000
x-ratelimit-remaining-tokens: 1200
x-ratelimit-reset-tokens: 6m0s`, NOW);
  assert.equal(a.multiBucket, true);
  assert.equal(a.buckets.length, 2);
  // Summary must be the token bucket, NOT the healthy request bucket.
  assert.equal(a.limit, 90000);
  assert.equal(a.remaining, 1200);
  assert.ok(a.percentRemaining < 5);
  assert.ok(a.warnings.some((w) => /tokens.*bucket/i.test(w)));
});

test('single-bucket OpenAI request headers stay back-compatible', () => {
  const a = analyze('x-ratelimit-limit-requests: 3500\nx-ratelimit-remaining-requests: 3480\nx-ratelimit-reset-requests: 6m0s', NOW);
  assert.equal(a.limit, 3500);
  assert.equal(a.remaining, 3480);
  assert.equal(a.reset.kind, 'duration');
  assert.equal(a.reset.secondsUntil, 360);
});

test('analyze splits Shopify composite into a full dashboard (was blank)', () => {
  // Regression: "39/40" used to leave limit/remaining/used all null.
  const a = analyze('x-shopify-shop-api-call-limit: 39/40', NOW);
  assert.equal(a.hasAnyRateLimitData, true);
  assert.equal(a.limit, 40);
  assert.equal(a.remaining, 1);
  assert.equal(a.used, 39);
  assert.equal(a.buckets.length, 1);
  assert.equal(a.buckets[0].name, 'REST call bucket');
});

test('analyze parses combined IETF single RateLimit header', () => {
  const a = analyze('RateLimit: limit=100, remaining=50, reset=60', NOW);
  assert.equal(a.limit, 100);
  assert.equal(a.remaining, 50);
  assert.equal(a.reset.kind, 'relative-seconds');
  assert.equal(a.reset.secondsUntil, 60);
  assert.equal(a.buckets[0].name, 'RateLimit');
});

test('combined RateLimit + redundant un-prefixed scalars yield one bucket, not two', () => {
  // A server that sends both the combined field and the same values restated as
  // separate un-prefixed fields must not produce a duplicate bucket for one quota.
  const a = analyze(
    'RateLimit: limit=100, remaining=50, reset=60\nRateLimit-Limit: 100\nRateLimit-Remaining: 50',
    NOW
  );
  assert.equal(a.buckets.length, 1);
  assert.equal(a.buckets[0].name, 'RateLimit');
  assert.equal(a.remaining, 50);
});

test('combined RateLimit alongside a distinct x-ratelimit bucket keeps both', () => {
  // A genuinely different vendor bucket must still be kept, not swallowed.
  const a = analyze(
    'RateLimit: limit=100, remaining=50, reset=60\nX-RateLimit-Limit: 5000\nX-RateLimit-Remaining: 10',
    NOW
  );
  const names = a.buckets.map((b) => b.name).sort();
  assert.deepEqual(names, ['RateLimit', 'requests']);
});

test('analyze parses Anthropic prefixed multi-bucket families incl output-tokens', () => {
  const a = analyze(`anthropic-ratelimit-requests-limit: 1000
anthropic-ratelimit-requests-remaining: 998
anthropic-ratelimit-input-tokens-limit: 80000
anthropic-ratelimit-input-tokens-remaining: 79000
anthropic-ratelimit-output-tokens-limit: 16000
anthropic-ratelimit-output-tokens-remaining: 300
anthropic-ratelimit-tokens-reset: 2099-01-01T00:01:00Z`, NOW);
  const names = a.buckets.map((b) => b.name);
  assert.ok(names.includes('requests'));
  assert.ok(names.includes('input-tokens'));
  assert.ok(names.includes('output-tokens'));
  // no empty orphan bucket from the shared -reset header
  assert.ok(!a.buckets.some((b) => b.limit == null && b.remaining == null && b.used == null));
  // worst bucket is output-tokens (300/16000)
  assert.equal(a.remaining, 300);
  assert.equal(a.limit, 16000);
});

test('multi-bucket rateLimited fires when any bucket is exhausted', () => {
  const a = analyze('x-ratelimit-limit-requests: 100\nx-ratelimit-remaining-requests: 40\nx-ratelimit-limit-tokens: 5000\nx-ratelimit-remaining-tokens: 0', NOW);
  assert.equal(a.rateLimited, true);
  assert.ok(a.warnings.some((w) => /tokens.*exhausted/i.test(w)));
});

// ── v1.1: reset uncertainty surfacing ─────────────────────────────────────────

test('interpretReset flags epoch-seconds as ambiguous with an alternate reading', () => {
  const r = interpretReset('1704067260', NOW);
  assert.equal(r.kind, 'epoch-s');
  assert.equal(r.ambiguous, true);
  assert.equal(r.raw, '1704067260');
  assert.ok(r.alt && r.alt.kind === 'relative-seconds');
  assert.ok(r.note && /epoch/i.test(r.note));
});

test('interpretReset notes a stale pre-2005 epoch value', () => {
  const r = interpretReset('1000000000', NOW); // 2001-09
  assert.ok(/2005|stale|bogus/i.test(r.note || ''));
});

test('interpretReset relative seconds are not marked ambiguous', () => {
  const r = interpretReset('240', NOW);
  assert.equal(r.ambiguous, false);
  assert.equal(r.raw, '240');
});
