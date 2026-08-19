// reference.js — static educational content: what each header means, how to
// read reset formats, and how to back off correctly. Pure data + one helper.

export const HEADERS = [
  {
    name: 'X-RateLimit-Limit',
    aka: 'RateLimit-Limit, X-Rate-Limit-Limit',
    means:
      'The maximum number of requests you may make in the current window. This is your ceiling, not a countdown.',
  },
  {
    name: 'X-RateLimit-Remaining',
    aka: 'RateLimit-Remaining, X-Rate-Limit-Remaining',
    means:
      'How many requests you have left in the current window. When this hits 0 the next call gets a 429.',
  },
  {
    name: 'X-RateLimit-Reset',
    aka: 'RateLimit-Reset, X-Rate-Limit-Reset',
    means:
      'When the window refills. Ambiguous by provider: an absolute UNIX timestamp (GitHub, X), seconds-until-reset (Reddit, IETF draft), or a duration string like "6m0s" (OpenAI). RateViz auto-detects which.',
  },
  {
    name: 'X-RateLimit-Used',
    aka: 'X-Rate-Limit-Used',
    means:
      'How many requests you have already spent this window. Usually equals Limit − Remaining, but some APIs count in-flight or reserved calls.',
  },
  {
    name: 'Retry-After',
    aka: 'RFC 7231 / RFC 6585',
    means:
      'Sent with 429 (and 503) responses. Either a number of seconds to wait, or an HTTP-date to wait until. If present, this is the authoritative back-off value — obey it exactly.',
  },
  {
    name: 'RateLimit-Policy',
    aka: 'IETF draft',
    means:
      'Describes the quota policy, e.g. "100;w=60" meaning 100 requests per 60-second window. Informational; pairs with the un-prefixed RateLimit-* headers.',
  },
];

export const RESET_FORMATS = [
  {
    kind: 'Absolute UNIX timestamp (seconds)',
    example: '4102462800',
    detect: 'A large integer ≥ 1,000,000,000. Convert with new Date(value * 1000).',
    used: 'GitHub, X (Twitter), Discord',
  },
  {
    kind: 'Absolute UNIX timestamp (milliseconds)',
    example: '4102462800000',
    detect: 'A very large integer ≥ 1,000,000,000,000. Use new Date(value) directly.',
    used: 'Some Mailgun / custom gateways',
  },
  {
    kind: 'Seconds until reset (relative)',
    example: '240',
    detect: 'A small integer. It is a countdown — add it to "now".',
    used: 'Reddit, IETF draft RateLimit-Reset',
  },
  {
    kind: 'Duration string',
    example: '6m0s / 300ms / 1h30m',
    detect: 'Contains unit letters (h/m/s/ms). Parse each component to seconds.',
    used: 'OpenAI',
  },
  {
    kind: 'HTTP-date',
    example: 'Wed, 21 Oct 2026 07:28:00 GMT',
    detect: 'RFC 1123 date string. Parse with Date.parse().',
    used: 'Retry-After (date form)',
  },
];

export const BACKOFF_TIPS = [
  'If Retry-After is present, sleep exactly that long. Do not out-clever the server.',
  'No Retry-After on a 429? Use exponential backoff with full jitter: sleep = random(0, base * 2^attempt).',
  'Cap the backoff (e.g. 60s) and the retry count (e.g. 5) so you fail loudly instead of hanging.',
  'Proactively throttle when Remaining / Limit drops below ~10% — do not wait for the 429.',
  'Treat clocks as skewed: prefer relative Retry-After / reset-after over absolute timestamps when both exist.',
  'Use idempotency keys on writes so a retried request cannot double-charge or double-send.',
];

/**
 * Pure helper: given base seconds and an attempt number (0-based), return the
 * full-jitter backoff *ceiling* in seconds. Exposed for the UI's little demo
 * and covered by tests.
 */
export function backoffCeiling(base, attempt, cap = 60) {
  if (!(base > 0) || attempt < 0) return 0;
  return Math.min(cap, base * Math.pow(2, attempt));
}
