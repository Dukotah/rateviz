import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HEADERS, RESET_FORMATS, BACKOFF_TIPS, backoffCeiling } from '../src/reference.js';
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
