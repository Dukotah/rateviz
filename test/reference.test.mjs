import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HEADERS, RESET_FORMATS, BACKOFF_TIPS, backoffCeiling, backoffSequence, toMarkdown } from '../src/reference.js';
import { analyze } from '../src/parse.js';
import { EXAMPLES } from '../data/examples.js';

test('HEADERS reference has entries with name + meaning', () => {
  assert.ok(HEADERS.length >= 5);
  for (const h of HEADERS) {
    assert.ok(h.name, 'name');
    assert.ok(h.means && h.means.length > 20, `${h.name} meaning`);
  }
});

test('RESET_FORMATS documents the ambiguous reset encodings', () => {
  const kinds = RESET_FORMATS.map((f) => f.kind.toLowerCase());
  assert.ok(kinds.some((k) => k.includes('unix') && k.includes('second')));
  assert.ok(kinds.some((k) => k.includes('duration')));
  assert.ok(kinds.some((k) => k.includes('relative') || k.includes('seconds until')));
});

test('BACKOFF_TIPS mentions Retry-After and jitter', () => {
  const joined = BACKOFF_TIPS.join(' ').toLowerCase();
  assert.ok(joined.includes('retry-after'));
  assert.ok(joined.includes('jitter'));
});

test('backoffCeiling grows exponentially and caps', () => {
  assert.equal(backoffCeiling(1, 0), 1);
  assert.equal(backoffCeiling(1, 1), 2);
  assert.equal(backoffCeiling(1, 2), 4);
  assert.equal(backoffCeiling(1, 3), 8);
  assert.equal(backoffCeiling(1, 10, 60), 60); // capped
});

test('backoffCeiling guards bad input', () => {
  assert.equal(backoffCeiling(0, 3), 0);
  assert.equal(backoffCeiling(1, -1), 0);
});

test('EXAMPLES all have id, label, and non-empty text', () => {
  assert.ok(EXAMPLES.length >= 6);
  const ids = new Set();
  for (const ex of EXAMPLES) {
    assert.ok(ex.id, 'id');
    assert.ok(ex.label, 'label');
    assert.ok(ex.text.includes(':'), `${ex.id} looks like headers`);
    ids.add(ex.id);
  }
  assert.equal(ids.size, EXAMPLES.length, 'example ids unique');
});

// ── v1.1: backoff sequence + markdown export ──────────────────────────────────

test('backoffSequence produces exponential ceilings capped', () => {
  const seq = backoffSequence(1, 5, 60);
  assert.equal(seq.length, 5);
  assert.deepEqual(seq.map((s) => s.ceiling), [1, 2, 4, 8, 16]);
  assert.deepEqual(seq.map((s) => s.attempt), [1, 2, 3, 4, 5]);
});

test('backoffSequence caps and guards bad input', () => {
  const seq = backoffSequence(10, 6, 60);
  assert.equal(seq[seq.length - 1].ceiling, 60); // capped
  assert.deepEqual(backoffSequence(0, 0), []);
  assert.deepEqual(backoffSequence(1, -3), []);
});

test('backoffSequence clamps runaway attempt counts', () => {
  assert.equal(backoffSequence(1, 999).length, 20);
});

test('toMarkdown renders both OpenAI buckets in a paste-ready block', () => {
  const NOW = 1704067200000;
  const a = analyze(`x-ratelimit-limit-requests: 3500
x-ratelimit-remaining-requests: 3480
x-ratelimit-limit-tokens: 90000
x-ratelimit-remaining-tokens: 1200`, NOW);
  const md = toMarkdown(a);
  assert.ok(md.includes('RateViz decode'));
  assert.ok(/requests/.test(md));
  assert.ok(/tokens/.test(md));
  assert.ok(/1200\/90000/.test(md));
});

test('toMarkdown handles no-data input gracefully', () => {
  const a = analyze('content-type: application/json', 1704067200000);
  const md = toMarkdown(a);
  assert.ok(/no rate-limit headers/i.test(md));
});

test('toMarkdown includes Retry-After and warnings', () => {
  const a = analyze('HTTP/2 429\nretry-after: 30', 1704067200000);
  const md = toMarkdown(a);
  assert.ok(/Retry-After/.test(md));
});
