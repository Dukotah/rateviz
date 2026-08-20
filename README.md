# RateViz

**Paste any API response headers and RateViz decodes every `X-RateLimit-*`, `RateLimit-*` and `Retry-After` header into a clean dashboard — current usage, remaining calls, reset time, a live countdown, and provider-specific guidance for popular APIs.**

**Live demo → https://dukotah.github.io/rateviz/**

You just got a `429 Too Many Requests`. Now you are squinting at a wall of headers trying to remember: is `X-RateLimit-Reset` a Unix timestamp, a countdown, or `6m0s`? Is `Retry-After` seconds or a date? Every provider does it differently. Paste the response into RateViz and just *see* the state.

Everything runs in your browser. No accounts, no servers, nothing is uploaded.

## Features

- **Paste anything** — raw response headers, browser DevTools copy, or a full `curl -v` dump (the `<`-prefixed response lines are parsed, request lines ignored).
- **Multi-bucket dashboard** — one quota bar per named bucket, each tone-colored independently. OpenAI's `requests` and `tokens` buckets, Anthropic's `input-tokens` / `output-tokens`, and any suffixed family render side by side, and the banner is driven off the *worst* bucket so a healthy request bucket never hides a near-empty token bucket.
- **Composite `used/size` parsing** — Shopify's `X-Shopify-Shop-Api-Call-Limit: 39/40` (and GraphQL cost values) are split into used / limit / remaining instead of leaving the dashboard blank.
- **Combined IETF header** — the ratified single-header form `RateLimit: limit=100, remaining=50, reset=60` and the `RateLimit-Policy: 100;w=60` quota list are parsed, alongside the older split `RateLimit-*` and `X-RateLimit-*` families.
- **Reset format auto-detection with honest uncertainty** — absolute Unix seconds (GitHub, X), milliseconds, seconds-until-reset (Reddit, IETF draft), OpenAI duration strings like `6m0s`, and HTTP-dates. Ambiguous epoch values now show the raw value and the alternate interpretation instead of presenting a guess as fact, and stale pre-2005 epochs are flagged.
- **Retry-After calculator** — decodes both delta-seconds and HTTP-date forms into a real countdown.
- **Backoff planner** — an interactive full-jitter exponential-backoff calculator that auto-seeds its base delay from a detected `Retry-After` / reset value.
- **Copy link + Copy as Markdown** — one click to copy a shareable deep-link, or the decoded summary (buckets, reset, warnings) as a paste-ready Markdown block for a bug report or Slack.
- **Provider detection** — recognizes GitHub, OpenAI, Anthropic, Stripe, X (Twitter), Reddit, Twilio, Mailgun, Cloudflare, Slack, Shopify, Discord, AWS API Gateway, Vercel, Notion, Airtable, Firebase/Google, GitLab and the IETF `RateLimit-*` draft from their header signatures, then shows provider-specific gotchas.
- **Smart warnings** — 429 without a `Retry-After`, negative remaining (burst limit tripped), stale/skewed reset times, `Used != Limit − Remaining`, a "you're under 10% quota" heads-up, and per-bucket exhaustion callouts.
- **Reference sections** — a header glossary, a reset-format cheat sheet, and a correct-backoff guide (obey `Retry-After`, otherwise exponential backoff with full jitter).
- **Deep-linkable** — your pasted headers are stored in the URL hash so you can bookmark or share a decoded response.
- **Zero dependencies, no build step, fully static.**

## How it works

All parsing lives in pure ES modules under [`src/`](src/) with zero browser globals, so they import and run under Node for tests:

- **`src/parse.js`** — tokenizes raw text (handling `curl -v` prefixes and status lines) into normalized headers, then builds named quota buckets (`buildBuckets`), splits composite `used/size` values (`parseComposite`), parses the combined IETF header (`parseCombinedRateLimit`) and policy list (`parsePolicy`), and interprets reset / `Retry-After`, disambiguating the reset encoding heuristically and surfacing its own uncertainty.
- **`src/providers.js`** — signature-based provider detection plus curated per-provider guidance for 19 APIs.
- **`src/reference.js`** — the static header glossary, reset-format table, backoff math (`backoffCeiling` / `backoffSequence`), and the Markdown exporter (`toMarkdown`).

[`index.html`](index.html) is the only file that touches the DOM; it imports everything from `src/` and inserts pasted text via `textContent` only (no `innerHTML`), so there is no XSS surface.

## Run tests locally

```
node --test
```

111 tests cover header tokenization, `curl -v` parsing, every reset encoding, `Retry-After` forms, multi-bucket splitting, composite `used/size` parsing, the combined IETF header, quota math, warnings, backoff math, Markdown export, and provider detection for each supported API.

> Note: run the bare `node --test` (it discovers `test/*.test.mjs` on its own). Do **not** pass `node --test test/` — that form errors out on some setups.

## Changelog

### v1.1.0 — trustworthy in the 429 moment

- **Multi-bucket rendering.** `analyze()` now returns an ordered array of named buckets (`buckets[]`) instead of collapsing everything to one scalar. OpenAI's `requests` + `tokens` and Anthropic's `input-tokens` / `output-tokens` render as separate quota bars, and the top-level summary + banner are driven off the *worst* bucket. Previously OpenAI showed a healthy `3480/3500` while silently hiding the `1200/90000` token bucket that was actually about to 429 you.
- **Composite `used/size` parsing.** Shopify's `39/40` (and GraphQL cost values) split into used / limit / remaining — the Shopify example used to render a completely blank dashboard.
- **Combined IETF single header.** `RateLimit: limit=100, remaining=50, reset=60` and `RateLimit-Policy: 100;w=60` are now parsed, matching the standard RateViz references.
- **Backoff planner.** The already-tested `backoffCeiling()` is now wired into an interactive full-jitter planner that auto-seeds from a detected `Retry-After` / reset.
- **Copy link + Copy as Markdown** buttons with a confirmation toast.
- **Reset uncertainty surfaced.** Ambiguous epoch values show the raw value and the alternate reading; stale pre-2005 epochs are flagged.
- **7 new providers** (Anthropic, AWS API Gateway, Vercel, Notion, Airtable, Firebase/Google, GitLab) bringing the total to 19.
- Test count corrected from 67 → **111** green.

## License

MIT © 2026 Dukotah
