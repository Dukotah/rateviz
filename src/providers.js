// providers.js — signatures + guidance for popular rate-limited APIs. Pure data
// plus a matcher. Each provider declares:
//   id, name, docs
//   match(map): given a lowercased header map, return a confidence score 0..1
//   resetKind: how the provider encodes its reset ('epoch-s' | 'relative-seconds'
//              | 'duration' | 'retry-after' | 'mixed')
//   tips: array of short actionable strings
//   scheme: one-line description of the limit scheme
//
// The matcher is intentionally conservative — it favors telltale header names
// and Server/Via banner strings over generic X-RateLimit-* which everyone uses.

export const PROVIDERS = [
  {
    id: 'github',
    name: 'GitHub',
    docs: 'https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api',
    scheme: 'Fixed hourly window; reset is an absolute Unix timestamp (seconds).',
    resetKind: 'epoch-s',
    tips: [
      'x-ratelimit-reset is an absolute UNIX timestamp in seconds — not a countdown.',
      'Authenticated requests get 5,000/hour; unauthenticated only 60/hour per IP.',
      'The Search API and GraphQL API have separate, smaller buckets — check x-ratelimit-resource.',
      'Secondary (abuse) rate limits are separate and return Retry-After; respect it exactly.',
    ],
    signals: (m) => {
      let s = 0;
      if (/github/i.test(m['server'] || '')) s += 0.6;
      if ('x-github-request-id' in m || 'x-github-media-type' in m) s += 0.6;
      if ('x-ratelimit-resource' in m) s += 0.4;
      if ('x-ratelimit-limit' in m && (m['x-ratelimit-limit'] === '5000' || m['x-ratelimit-limit'] === '60')) s += 0.15;
      return s;
    },
  },
  {
    id: 'openai',
    name: 'OpenAI',
    docs: 'https://platform.openai.com/docs/guides/rate-limits',
    scheme: 'Dual limits (requests + tokens); reset is a DURATION string like "6m0s".',
    resetKind: 'duration',
    tips: [
      'You get two independent limits: requests-per-minute AND tokens-per-minute. Either can 429 you.',
      'x-ratelimit-reset-requests / -tokens are durations ("1s", "6m0s"), not timestamps.',
      'Watch x-ratelimit-remaining-tokens — long prompts drain the token bucket far faster than the request bucket.',
      'On 429, honor Retry-After if present; otherwise back off using the reset duration.',
    ],
    signals: (m) => {
      let s = 0;
      if ('x-ratelimit-limit-requests' in m || 'x-ratelimit-limit-tokens' in m) s += 0.8;
      if ('x-ratelimit-remaining-tokens' in m) s += 0.5;
      if ('openai-organization' in m || 'openai-version' in m || 'x-request-id' in m) s += 0.3;
      return s;
    },
  },
  {
    id: 'stripe',
    name: 'Stripe',
    docs: 'https://stripe.com/docs/rate-limits',
    scheme: 'Per-account request rate; 429s return a rate_limit error, no standard X-RateLimit-* headers.',
    resetKind: 'retry-after',
    tips: [
      'Stripe does NOT expose X-RateLimit-* headers — you only learn the limit by getting a 429.',
      'Live mode allows ~100 read + 100 write requests/second; test mode is lower (~25).',
      'On 429 the body has type "rate_limit" — retry with exponential backoff and idempotency keys.',
      'Use the Request-Id header (request-id) when contacting support about throttling.',
    ],
    signals: (m) => {
      let s = 0;
      if ('stripe-version' in m || 'request-id' in m && /^req_/.test(m['request-id'] || '')) s += 0.7;
      if (/stripe/i.test(m['server'] || '')) s += 0.5;
      return s;
    },
  },
  {
    id: 'twitter',
    name: 'X (Twitter)',
    docs: 'https://developer.twitter.com/en/docs/twitter-api/rate-limits',
    scheme: '15-minute windows; reset is an absolute Unix timestamp (seconds). Note hyphen: x-rate-limit-*.',
    resetKind: 'epoch-s',
    tips: [
      'Header names use an extra hyphen: x-rate-limit-limit / -remaining / -reset (not x-ratelimit-*).',
      'Limits reset in 15-minute windows; x-rate-limit-reset is an absolute UNIX timestamp.',
      'Each endpoint has its own bucket — hitting one does not exhaust another.',
      'App-only (bearer) and user-context tokens have different limits for the same endpoint.',
    ],
    signals: (m) => {
      let s = 0;
      if ('x-rate-limit-limit' in m || 'x-rate-limit-remaining' in m || 'x-rate-limit-reset' in m) s += 0.8;
      if ('x-transaction-id' in m || 'x-connection-hash' in m) s += 0.4;
      return s;
    },
  },
  {
    id: 'reddit',
    name: 'Reddit',
    docs: 'https://support.reddithelp.com/hc/en-us/articles/16160319875092',
    scheme: '10-minute windows; reset is SECONDS UNTIL reset (relative), values may be fractional.',
    resetKind: 'relative-seconds',
    tips: [
      'x-ratelimit-reset is the number of SECONDS until the window resets — a countdown, not a timestamp.',
      'x-ratelimit-remaining can be fractional (e.g. "297.0").',
      'OAuth clients get 100 queries/minute per client id; averaged over a 10-minute window.',
      'Set a descriptive User-Agent or Reddit will throttle you harder.',
    ],
    signals: (m) => {
      let s = 0;
      const rem = m['x-ratelimit-remaining'];
      if (rem != null && /\.\d/.test(rem)) s += 0.6; // fractional remaining is a Reddit tell
      if (/reddit/i.test(m['server'] || '') || 'x-ua-compatible' in m) s += 0.3;
      return s;
    },
  },
  {
    id: 'twilio',
    name: 'Twilio',
    docs: 'https://www.twilio.com/docs/usage/rest-api-response-headers',
    scheme: 'Concurrency + per-resource limits; 429s return Retry-After.',
    resetKind: 'retry-after',
    tips: [
      'Twilio throttles on concurrency and messaging rate; on 429 read Retry-After (seconds).',
      'Message send rate is governed by your number type and messaging service, not a simple header.',
      'Idempotency: safe to retry after Retry-After; use Idempotency-Key on POSTs where supported.',
    ],
    signals: (m) => {
      let s = 0;
      if ('twilio-request-id' in m || 'twilio-request-duration' in m) s += 0.8;
      if (/twilio/i.test(m['server'] || '')) s += 0.4;
      return s;
    },
  },
  {
    id: 'mailgun',
    name: 'Mailgun',
    docs: 'https://documentation.mailgun.com/en/latest/api-intro.html#rate-limit',
    scheme: 'Per-endpoint request limits; standard X-RateLimit-* with reset as Unix ms or seconds.',
    resetKind: 'mixed',
    tips: [
      'Mailgun uses X-RateLimit-Limit / -Remaining / -Reset; reset may be a millisecond timestamp.',
      'Sending throughput is also capped by your plan and domain reputation, independent of the API rate limit.',
      'On 429, back off and retry — transient sends are safe with a unique message id.',
    ],
    signals: (m) => {
      let s = 0;
      if (/mailgun/i.test(m['server'] || '')) s += 0.7;
      return s;
    },
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    docs: 'https://developers.cloudflare.com/fundamentals/api/reference/limits/',
    scheme: 'API: 1,200 requests / 5 minutes per user. Edge WAF rate limiting returns 429 + Retry-After.',
    resetKind: 'retry-after',
    tips: [
      'The Cloudflare API allows 1,200 requests per five minutes per user token.',
      'A 429 from cf-* headers (cf-ray present) may come from WAF rate-limiting, not the API itself.',
      'Honor Retry-After on 429; the cf-ray id is useful for support tickets.',
    ],
    signals: (m) => {
      let s = 0;
      if ('cf-ray' in m) s += 0.7;
      if (/cloudflare/i.test(m['server'] || '')) s += 0.5;
      return s;
    },
  },
  {
    id: 'slack',
    name: 'Slack',
    docs: 'https://api.slack.com/apis/rate-limits',
    scheme: 'Per-method tiers (Tier 1–4); 429s always include Retry-After (seconds).',
    resetKind: 'retry-after',
    tips: [
      'Slack sorts methods into Tiers 1–4; each tier has a different per-minute budget.',
      'On 429 Slack ALWAYS sends Retry-After in seconds — sleep exactly that long, then retry.',
      'chat.postMessage is roughly 1 message/second per channel regardless of tier.',
    ],
    signals: (m) => {
      let s = 0;
      if ('x-slack-req-id' in m || 'x-slack-backend' in m) s += 0.8;
      if (/slack/i.test(m['server'] || '')) s += 0.4;
      return s;
    },
  },
  {
    id: 'shopify',
    name: 'Shopify',
    docs: 'https://shopify.dev/docs/api/usage/rate-limits',
    scheme: 'Leaky-bucket. REST uses X-Shopify-Shop-Api-Call-Limit "used/bucket"; GraphQL uses cost points.',
    resetKind: 'retry-after',
    tips: [
      'REST: X-Shopify-Shop-Api-Call-Limit shows "used/bucket" (e.g. "32/40") — a leaky bucket, not a window.',
      'The bucket leaks ~2 requests/second (standard plans); pace to stay under the bucket size.',
      'GraphQL is billed in query cost points, not request count — check the extensions.cost field.',
      'On 429 Shopify returns Retry-After; respect it and slow down.',
    ],
    signals: (m) => {
      let s = 0;
      if ('x-shopify-shop-api-call-limit' in m) s += 0.9;
      if ('x-shopify-api-version' in m || 'x-request-id' in m && 'x-sorting-hat-shopid' in m) s += 0.4;
      return s;
    },
  },
  {
    id: 'discord',
    name: 'Discord',
    docs: 'https://discord.com/developers/docs/topics/rate-limits',
    scheme: 'Per-route buckets; reset via X-RateLimit-Reset (epoch seconds, may be fractional) + Reset-After.',
    resetKind: 'epoch-s',
    tips: [
      'Discord scopes limits per bucket — read x-ratelimit-bucket to know which requests share a budget.',
      'x-ratelimit-reset is a UNIX timestamp (with fractional seconds); x-ratelimit-reset-after is a countdown.',
      'A global 429 sets x-ratelimit-global: true — stop ALL requests, not just the one route.',
      'The 429 body includes retry_after in seconds (float) — sleep that long.',
    ],
    signals: (m) => {
      let s = 0;
      if ('x-ratelimit-bucket' in m || 'x-ratelimit-reset-after' in m || 'x-ratelimit-global' in m) s += 0.9;
      if (/discord/i.test(m['via'] || '') || /cloudflare/i.test(m['server'] || '') && 'x-ratelimit-bucket' in m) s += 0.2;
      return s;
    },
  },
  {
    id: 'rfc',
    name: 'RFC / IETF draft',
    docs: 'https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/',
    scheme: 'Standard RateLimit headers. Split form (RateLimit-Remaining) or the ratified combined form (RateLimit: limit=100, remaining=50, reset=60).',
    resetKind: 'relative-seconds',
    tips: [
      'The un-prefixed RateLimit-Limit / -Remaining / -Reset headers follow the IETF draft standard.',
      'The ratified combined form packs everything into one header: RateLimit: limit=100, remaining=50, reset=60.',
      'RateLimit-Reset here is the number of SECONDS until the window resets (relative).',
      'RateLimit-Policy carries the quota list like "100;w=60" — 100 requests per 60-second window.',
    ],
    signals: (m) => {
      let s = 0;
      if ('ratelimit-limit' in m || 'ratelimit-remaining' in m || 'ratelimit-reset' in m) s += 0.7;
      if ('ratelimit' in m && /(?:^|[\s,;])(?:limit|remaining|reset)\s*=/.test(m['ratelimit'] || '')) s += 0.8;
      if ('ratelimit-policy' in m) s += 0.3;
      return s;
    },
  },
  {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    docs: 'https://docs.anthropic.com/en/api/rate-limits',
    scheme: 'Multiple independent buckets (requests, input-tokens, output-tokens); reset is an RFC 3339 timestamp per bucket.',
    resetKind: 'mixed',
    tips: [
      'Anthropic exposes separate buckets: anthropic-ratelimit-requests-*, -input-tokens-*, -output-tokens-*, and a combined -tokens-*.',
      'Each *-reset header is an absolute RFC 3339 (ISO 8601) timestamp, not a countdown or duration.',
      'Long outputs drain the output-token bucket fastest — watch anthropic-ratelimit-output-tokens-remaining.',
      'On 429 honor retry-after (seconds); tier upgrades raise all buckets together.',
    ],
    signals: (m) => {
      let s = 0;
      for (const k of Object.keys(m)) if (k.startsWith('anthropic-ratelimit-')) { s += 0.9; break; }
      if ('anthropic-organization-id' in m || 'request-id' in m && /^req_/.test(m['request-id'] || '')) s += 0.2;
      return s;
    },
  },
  {
    id: 'aws',
    name: 'AWS API Gateway',
    docs: 'https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-request-throttling.html',
    scheme: 'Token-bucket throttling (steady-state rate + burst). 429 returns no X-RateLimit-* — you get a Throttling/LimitExceeded error.',
    resetKind: 'retry-after',
    tips: [
      'API Gateway throttles with a token bucket: a steady-state rate plus a burst allowance — there is no remaining-count header.',
      'A throttled request returns 429 with "Too Many Requests" and an x-amzn-RequestId / x-amzn-ErrorType you should log.',
      'Account, stage, and per-method throttling stack — the tightest applicable limit wins.',
      'Retry with exponential backoff and jitter; the AWS SDKs do this for you by default.',
    ],
    signals: (m) => {
      let s = 0;
      if ('x-amzn-requestid' in m || 'x-amzn-errortype' in m || 'x-amz-apigw-id' in m) s += 0.85;
      if ('x-amzn-trace-id' in m) s += 0.2;
      return s;
    },
  },
  {
    id: 'vercel',
    name: 'Vercel',
    docs: 'https://vercel.com/docs/errors/rate-limits',
    scheme: 'Platform + REST API limits; 429 returns Retry-After and x-ratelimit-* on the REST API.',
    resetKind: 'mixed',
    tips: [
      'The Vercel REST API sends x-ratelimit-limit / -remaining / -reset (reset is an epoch-seconds timestamp).',
      'Edge/platform 429s carry Retry-After and an x-vercel-id for support tickets.',
      'Deployment and build actions have separate, lower limits than read endpoints.',
      'Honor Retry-After exactly; the x-vercel-id identifies the specific edge request.',
    ],
    signals: (m) => {
      let s = 0;
      if ('x-vercel-id' in m || 'x-vercel-cache' in m) s += 0.8;
      if (/vercel/i.test(m['server'] || '')) s += 0.4;
      return s;
    },
  },
  {
    id: 'notion',
    name: 'Notion',
    docs: 'https://developers.notion.com/reference/request-limits',
    scheme: 'Average ~3 requests/second per integration; 429 returns Retry-After (seconds).',
    resetKind: 'retry-after',
    tips: [
      'Notion averages roughly 3 requests per second per integration — bursts above that get 429ed.',
      'On 429 read Retry-After (seconds) and sleep exactly that long before retrying.',
      'There are no X-RateLimit-* headers on success — you only learn the limit by tripping it.',
      'Large payloads and property/block size caps are separate from the rate limit.',
    ],
    signals: (m) => {
      let s = 0;
      if ('x-notion-request-id' in m) s += 0.85;
      if (/notion/i.test(m['server'] || '')) s += 0.4;
      return s;
    },
  },
  {
    id: 'airtable',
    name: 'Airtable',
    docs: 'https://airtable.com/developers/web/api/rate-limits',
    scheme: '5 requests/second per base; a 429 triggers a mandatory 30-second cooldown.',
    resetKind: 'retry-after',
    tips: [
      'Airtable caps at 5 requests per second per base — exceed it and you get a 429.',
      'After a 429 you must wait 30 seconds before that base will accept requests again.',
      'There are no remaining-count headers; pace client-side to stay under 5 rps.',
      'Batch record writes (up to 10 per request) to do more work within the same budget.',
    ],
    signals: (m) => {
      let s = 0;
      if (/airtable/i.test(m['server'] || '')) s += 0.6;
      if ('x-airtable-request-id' in m || 'airtable-request-id' in m) s += 0.85;
      return s;
    },
  },
  {
    id: 'firebase',
    name: 'Firebase / Google APIs',
    docs: 'https://firebase.google.com/docs/firestore/quotas',
    scheme: 'Per-project quotas measured per minute/day; 429 RESOURCE_EXHAUSTED, backed by Google API quota headers.',
    resetKind: 'retry-after',
    tips: [
      'Google/Firebase report throttling as 429 RESOURCE_EXHAUSTED with a status in the JSON body.',
      'Quotas are per-project and per-minute/per-day — check the Google Cloud console quota page, not a header.',
      'x-ratelimit-* is not standard here; some Google APIs send x-ratelimit-limit on quota-metered endpoints.',
      'Retry RESOURCE_EXHAUSTED with exponential backoff; request a quota increase for sustained load.',
    ],
    signals: (m) => {
      let s = 0;
      if (/(?:esf|scaffolding on hfe|gse|gws)/i.test(m['server'] || '') || /google/i.test(m['server'] || '')) s += 0.6;
      if ('x-guploader-uploadid' in m || 'x-goog-api-client' in m) s += 0.4;
      return s;
    },
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    docs: 'https://docs.gitlab.com/ee/user/gitlab_com/#gitlabcom-specific-rate-limits',
    scheme: 'Standard RateLimit-* headers; reset is an absolute UNIX timestamp (seconds).',
    resetKind: 'epoch-s',
    tips: [
      'GitLab sends RateLimit-Limit / -Remaining / -Reset plus RateLimit-Observed and RateLimit-ResetTime.',
      'RateLimit-Reset is an absolute UNIX timestamp (seconds); RateLimit-ResetTime is the same as an HTTP date.',
      'gitlab.com authenticated API allows ~2,000 requests/minute per user; unauthenticated is far lower.',
      'On 429 honor Retry-After; raw/blob and search endpoints have their own tighter limits.',
    ],
    signals: (m) => {
      let s = 0;
      if ('ratelimit-observed' in m || 'ratelimit-resettime' in m) s += 0.85;
      if ('gitlab-lb' in m || 'x-gitlab-meta' in m) s += 0.4;
      return s;
    },
  },
];

/**
 * Detect the most likely provider from a lowercased header map.
 * Returns { provider, score, ranked } where ranked is all candidates > 0
 * sorted by score descending. provider is null if nothing scored high enough.
 *
 * @param {Object<string,string>} map lowercased header name -> value
 * @param {number} [threshold]
 */
export function detectProvider(map, threshold = 0.5) {
  if (!map || typeof map !== 'object') map = {};
  const ranked = PROVIDERS.map((p) => ({ id: p.id, name: p.name, provider: p, score: round(p.signals(map)) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);

  const top = ranked[0];
  const provider = top && top.score >= threshold ? top.provider : null;
  return { provider, score: top ? top.score : 0, ranked };
}

export function getProvider(id) {
  return PROVIDERS.find((p) => p.id === id) || null;
}

function round(n) {
  return Math.round(n * 100) / 100;
}
