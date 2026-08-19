# RateViz

**Paste any API response headers and RateViz decodes every `X-RateLimit-*`, `RateLimit-*` and `Retry-After` header into a clean dashboard — current usage, remaining calls, reset time, a live countdown, and provider-specific guidance for popular APIs.**

**Live demo → https://dukotah.github.io/rateviz/**

You just got a `429 Too Many Requests`. Now you are squinting at a wall of headers trying to remember: is `X-RateLimit-Reset` a Unix timestamp, a countdown, or `6m0s`? Is `Retry-After` seconds or a date? Every provider does it differently. Paste the response into RateViz and just *see* the state.

Everything runs in your browser. No accounts, no servers, nothing is uploaded.

## Features

- **Paste anything** — raw response headers, browser DevTools copy, or a full `curl -v` dump (the `<`-prefixed response lines are parsed, request lines ignored).
- **Live dashboard** — quota bar (used / limit), remaining calls, used, and reset time as an absolute time *and* a ticking countdown.
- **Reset format auto-detection** — absolute Unix seconds (GitHub, X), milliseconds, seconds-until-reset (Reddit, IETF draft), OpenAI duration strings like `6m0s`, and HTTP-dates.
- **Retry-After calculator** — decodes both delta-seconds and HTTP-date forms into a real countdown.
- **Provider detection** — recognizes GitHub, OpenAI, Stripe, X (Twitter), Reddit, Twilio, Mailgun, Cloudflare, Slack, Shopify, Discord and the IETF `RateLimit-*` draft from their header signatures, then shows provider-specific gotchas.
- **Smart warnings** — 429 without a `Retry-After`, negative remaining (burst limit tripped), stale/skewed reset times, `Used != Limit − Remaining`, and a "you're under 10% quota" heads-up.
- **Reference sections** — a header glossary, a reset-format cheat sheet, and a correct-backoff guide (obey `Retry-After`, otherwise exponential backoff with full jitter).
- **Deep-linkable** — your pasted headers are stored in the URL hash so you can bookmark or share a decoded response.
- **Zero dependencies, no build step, fully static.**

## How it works

All parsing lives in pure ES modules under [`src/`](src/) with zero browser globals, so they import and run under Node for tests:

- **`src/parse.js`** — tokenizes raw text (handling `curl -v` prefixes and status lines) into normalized headers, then interprets limit / remaining / used / reset / `Retry-After`, disambiguating the reset encoding heuristically.
- **`src/providers.js`** — signature-based provider detection plus curated per-provider guidance.
- **`src/reference.js`** — the static header glossary, reset-format table, and backoff tips.

[`index.html`](index.html) is the only file that touches the DOM; it imports everything from `src/` and inserts pasted text via `textContent` only (no `innerHTML`), so there is no XSS surface.

## Run tests locally

```
node --test
```

67 tests cover header tokenization, `curl -v` parsing, every reset encoding, `Retry-After` forms, quota math, warnings, and provider detection for each supported API.

## License

MIT © 2026 Dukotah
