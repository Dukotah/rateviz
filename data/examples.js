// examples.js — realistic pasteable header blobs, one click each. Pure data.
// Timestamps use a fixed far-future epoch so the demo always shows a live
// countdown regardless of when someone opens the page.

// A helper isn't exported (kept inline) so this file stays plain data.
export const EXAMPLES = [
  {
    id: 'github-429',
    label: 'GitHub — quota exhausted (429)',
    text: `HTTP/2 429
server: GitHub.com
x-github-request-id: 8B4A:1F2C:1234567:2345678:66F0A1B2
x-ratelimit-limit: 5000
x-ratelimit-remaining: 0
x-ratelimit-used: 5000
x-ratelimit-reset: 4102462800
x-ratelimit-resource: core
content-type: application/json; charset=utf-8`,
  },
  {
    id: 'github-ok',
    label: 'GitHub — healthy request',
    text: `HTTP/2 200
server: GitHub.com
x-github-request-id: 0000:1111:2222:3333:66F0A1B2
x-ratelimit-limit: 5000
x-ratelimit-remaining: 4832
x-ratelimit-used: 168
x-ratelimit-reset: 4102462800
x-ratelimit-resource: core`,
  },
  {
    id: 'openai-tokens',
    label: 'OpenAI — token bucket nearly empty',
    text: `HTTP/1.1 200 OK
openai-organization: org-abc123
openai-version: 2020-10-01
x-request-id: req_abc123def456
x-ratelimit-limit-requests: 3500
x-ratelimit-remaining-requests: 3480
x-ratelimit-reset-requests: 17ms
x-ratelimit-limit-tokens: 90000
x-ratelimit-remaining-tokens: 1200
x-ratelimit-reset-tokens: 6m0s`,
  },
  {
    id: 'twitter-window',
    label: 'X (Twitter) — 15-minute window',
    text: `HTTP/1.1 200 OK
x-rate-limit-limit: 900
x-rate-limit-remaining: 12
x-rate-limit-reset: 4102462800
x-transaction-id: 00abc00def00`,
  },
  {
    id: 'reddit-countdown',
    label: 'Reddit — relative reset (seconds)',
    text: `HTTP/1.1 200 OK
server: reddit
x-ratelimit-used: 3
x-ratelimit-remaining: 297.0
x-ratelimit-reset: 240`,
  },
  {
    id: 'stripe-retry',
    label: 'Stripe — 429 with Retry-After only',
    text: `HTTP/1.1 429 Too Many Requests
server: nginx
stripe-version: 2024-06-20
request-id: req_1PxYzabcDEF
retry-after: 5
content-type: application/json`,
  },
  {
    id: 'shopify-bucket',
    label: 'Shopify — leaky bucket (used/size)',
    text: `HTTP/1.1 200 OK
x-shopify-shop-api-call-limit: 39/40
x-shopify-api-version: 2024-07
x-request-id: 1a2b3c4d-5e6f`,
  },
  {
    id: 'rfc-standard',
    label: 'IETF draft — RateLimit-* standard',
    text: `HTTP/1.1 200 OK
ratelimit-limit: 100
ratelimit-remaining: 42
ratelimit-reset: 30
ratelimit-policy: 100;w=60`,
  },
  {
    id: 'rfc-combined',
    label: 'IETF — combined single RateLimit header',
    text: `HTTP/1.1 200 OK
ratelimit: limit=100, remaining=50, reset=60
ratelimit-policy: 100;w=60`,
  },
  {
    id: 'anthropic-tokens',
    label: 'Anthropic — output tokens nearly empty',
    text: `HTTP/1.1 200 OK
request-id: req_011CQ...
anthropic-organization-id: org-xyz
anthropic-ratelimit-requests-limit: 1000
anthropic-ratelimit-requests-remaining: 998
anthropic-ratelimit-input-tokens-limit: 80000
anthropic-ratelimit-input-tokens-remaining: 79000
anthropic-ratelimit-output-tokens-limit: 16000
anthropic-ratelimit-output-tokens-remaining: 300
anthropic-ratelimit-tokens-reset: 2099-01-01T00:01:00Z`,
  },
  {
    id: 'curl-paste',
    label: 'Raw curl -v paste',
    text: `* Connected to api.example.com (93.184.216.34) port 443
> GET /v1/users HTTP/2
> Host: api.example.com
> Authorization: Bearer sk_test_xxx
< HTTP/2 429
< server: cloudflare
< cf-ray: 8b4a1f2c1234-SJC
< retry-after: 12
< x-ratelimit-limit: 1200
< x-ratelimit-remaining: 0
< content-type: application/json`,
  },
];
