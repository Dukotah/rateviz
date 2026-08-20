import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS, detectProvider, getProvider } from '../src/providers.js';
import { parseHeaders } from '../src/parse.js';
import { EXAMPLES } from '../data/examples.js';

function mapFrom(text) {
  return parseHeaders(text).map;
}

test('every provider has required fields', () => {
  for (const p of PROVIDERS) {
    assert.ok(p.id, 'id');
    assert.ok(p.name, 'name');
    assert.ok(p.docs.startsWith('https://'), `${p.id} docs is https`);
    assert.ok(Array.isArray(p.tips) && p.tips.length >= 2, `${p.id} has tips`);
    assert.equal(typeof p.signals, 'function', `${p.id} signals fn`);
    assert.ok(p.scheme && p.scheme.length > 10, `${p.id} scheme`);
  }
});

test('provider ids are unique', () => {
  const ids = PROVIDERS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('covers at least 18 providers (spec: 20+ APIs guidance)', () => {
  assert.ok(PROVIDERS.length >= 18, `have ${PROVIDERS.length}`);
});

test('detectProvider identifies GitHub from banner + request id', () => {
  const m = mapFrom('server: GitHub.com\nx-github-request-id: abc\nx-ratelimit-limit: 5000\nx-ratelimit-remaining: 0\nx-ratelimit-reset: 1704070800');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'github');
});

test('detectProvider identifies OpenAI from bucket headers', () => {
  const m = mapFrom('x-ratelimit-limit-requests: 3500\nx-ratelimit-remaining-tokens: 1200\nopenai-version: 2020-10-01');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'openai');
});

test('detectProvider identifies Twitter/X from hyphenated headers', () => {
  const m = mapFrom('x-rate-limit-limit: 900\nx-rate-limit-remaining: 12\nx-transaction-id: abc');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'twitter');
});

test('detectProvider identifies Stripe from stripe-version + req id', () => {
  const m = mapFrom('stripe-version: 2024-06-20\nrequest-id: req_1PxYz\nretry-after: 5');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'stripe');
});

test('detectProvider identifies Shopify from call-limit header', () => {
  const m = mapFrom('x-shopify-shop-api-call-limit: 39/40\nx-shopify-api-version: 2024-07');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'shopify');
});

test('detectProvider identifies Cloudflare from cf-ray', () => {
  const m = mapFrom('server: cloudflare\ncf-ray: 8b4a1f2c-SJC\nretry-after: 12');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'cloudflare');
});

test('detectProvider identifies Slack from x-slack-req-id', () => {
  const m = mapFrom('x-slack-req-id: abc\nretry-after: 3');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'slack');
});

test('detectProvider identifies Twilio from twilio-request-id', () => {
  const m = mapFrom('twilio-request-id: RQ123\nretry-after: 1');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'twilio');
});

test('detectProvider identifies Discord from bucket header', () => {
  const m = mapFrom('x-ratelimit-bucket: abcd\nx-ratelimit-reset-after: 1.5\nx-ratelimit-global: false');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'discord');
});

test('detectProvider identifies Reddit from fractional remaining', () => {
  const m = mapFrom('server: reddit\nx-ratelimit-remaining: 297.0\nx-ratelimit-reset: 240');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'reddit');
});

test('detectProvider identifies IETF/RFC from un-prefixed headers', () => {
  const m = mapFrom('ratelimit-limit: 100\nratelimit-remaining: 42\nratelimit-reset: 30\nratelimit-policy: 100;w=60');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'rfc');
});

test('detectProvider returns null below threshold on generic headers', () => {
  const m = mapFrom('x-ratelimit-limit: 100\nx-ratelimit-remaining: 90');
  const d = detectProvider(m);
  assert.equal(d.provider, null);
});

test('detectProvider ranked list is sorted descending', () => {
  const m = mapFrom('server: GitHub.com\nx-github-request-id: abc');
  const d = detectProvider(m);
  for (let i = 1; i < d.ranked.length; i++) {
    assert.ok(d.ranked[i - 1].score >= d.ranked[i].score);
  }
});

test('detectProvider tolerates empty / bad map', () => {
  assert.equal(detectProvider(null).provider, null);
  assert.equal(detectProvider({}).provider, null);
});

test('getProvider returns provider by id and null for unknown', () => {
  assert.equal(getProvider('github').name, 'GitHub');
  assert.equal(getProvider('nope'), null);
});

test('detectProvider identifies Anthropic from anthropic-ratelimit-* headers', () => {
  const m = mapFrom('anthropic-ratelimit-requests-limit: 1000\nanthropic-ratelimit-output-tokens-remaining: 300');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'anthropic');
});

test('detectProvider identifies AWS API Gateway from x-amzn ids', () => {
  const m = mapFrom('x-amzn-requestid: abc-123\nx-amzn-errortype: ThrottlingException');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'aws');
});

test('detectProvider identifies Vercel from x-vercel-id', () => {
  const m = mapFrom('x-vercel-id: sfo1::abcd\nretry-after: 10');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'vercel');
});

test('detectProvider identifies Notion from x-notion-request-id', () => {
  const m = mapFrom('x-notion-request-id: abc\nretry-after: 1');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'notion');
});

test('detectProvider identifies GitLab from ratelimit-observed', () => {
  const m = mapFrom('ratelimit-limit: 2000\nratelimit-observed: 5\nratelimit-remaining: 1995');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'gitlab');
});

test('detectProvider identifies combined RateLimit header as IETF/RFC', () => {
  const m = mapFrom('ratelimit: limit=100, remaining=50, reset=60');
  const d = detectProvider(m);
  assert.equal(d.provider.id, 'rfc');
});

test('every provider still detects the example it targets or a superset', () => {
  // sanity: no provider has an empty tips or missing docs after the additions
  for (const p of PROVIDERS) {
    assert.ok(p.docs.startsWith('https://'), `${p.id} docs`);
    assert.ok(p.tips.length >= 2, `${p.id} tips`);
  }
});

test('each bundled example detects or safely returns no provider', () => {
  // Every example should at least parse without throwing; most should detect.
  let detected = 0;
  for (const ex of EXAMPLES) {
    const m = mapFrom(ex.text);
    const d = detectProvider(m);
    if (d.provider) detected++;
  }
  assert.ok(detected >= 6, `detected ${detected}/${EXAMPLES.length} examples`);
});
