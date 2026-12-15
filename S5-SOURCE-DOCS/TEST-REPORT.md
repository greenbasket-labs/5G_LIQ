# Test report (run 2026-12-11, Linux sandbox, Node 22, Rust stable)

| Suite | Command | Result |
|---|---|---|
| JavaScript (8 files) | `npm test` | **70 / 70 pass** |
| Rust native core (allow-list, redaction, atomic store, HTTP, Telegram vs. mock server) | `npm run test:rust` | **19 / 19 pass** |
| Tauri crate compile check (Linux) | `cargo check` in `src-tauri` | pass (Windows build **not** done) |
| Browser UI check (headless Chromium, simulated backend) | `npm run test:ui` | pass, 0 page errors |

## Against your 12 acceptance criteria
| # | Criterion | Evidence | Status |
|---|---|---|---|
| 1 | HUNTER logic preserved | `engine-preservation.test.js`: engine file byte-identical to original lines 143–354 (SHA-256 pinned); `analyze()` output identical to a fresh VM load of the original on 44 series; adapter has no detection code | **Verified** |
| 2 | Manual mint entry | `tracker.test.js` (malformed / bad base58 / empty / duplicate / unknown token / whitespace); UI check | **Verified** (offline mock data) |
| 3 | Up to 10 tokens | 10 accepted, 11th refused, remove frees a slot, nothing auto-added | **Verified** |
| 4 | Fallback + rate limits | `request-scheduler.test.js` (spacing, 429 + Retry-After, over-long 429 → fail-fast for fallback, 5xx/timeout back-off, 4xx no retry, 402, circuit breaker, cache, de-dup); `data-service.test.js` (discovery fallback, candle fallback, key-required refusal, unit-mismatch rejection) | **Verified vs. simulated providers; not vs. live APIs** |
| 5 | Candle-close & 3-candle behaviour on historical data | Candle-by-candle walk-forward for reclaim on candle 1, 2 and 3: first confirmation appears exactly when the reclaim candle closes (+30 s grace); formed ≠ confirmed timestamps | **Verified on synthetic series; real historical data NOT tested** |
| 6 | Unconfirmed never signals | sweep without reclaim: 0 signals / 0 Telegram over 5 h; rising series: 0; mid-reclaim evaluation: 0 | **Verified** |
| 7 | Telegram + duplicates | message content, one message per event, retry after failures w/o duplicates, no re-send after restart, disabled mode, HTML escaping; Rust client vs. mock Bot API (button fallback, 401/429 text, token never in errors) | **Verified vs. mocks; real Telegram NOT tested** |
| 8 | No continuous polling | 10 tokens × 6 h: ≈240 candle requests (one per token per 15m close) + 24 batched price requests, total < 400 vs. 43,200 for a 5 s poller; 1h token fetched hourly; no duplicate fetch within a candle | **Verified** |
| 9 | Persistence | restart test: tokens, signal history and dedupe keys survive; Rust store: atomic write, corrupt-file → `.bak` | **Verified** (in-memory store in JS test; Rust store tested separately) |
| 10 | Live trading off by default | defaults, inconsistent-settings collapse, guard limits, emergency disable, no signer; UI shows PAPER and blocked reasons | **Verified** |
| 11 | Run all tests | table above | **Done** |
| 12 | Build & test Windows app | — | **NOT DONE** (no Windows toolchain here; use `BUILD-WINDOWS.bat` or the GitHub workflow) |

## Defects found and fixed by these tests
* JS logger did not redact `…/bot123456789:TOKEN/…` (regex `\b` never matched there) — fixed, regression test added.
* `setTimeout` stored as a bare function threw "Illegal invocation" in a browser/WebView (would have stopped the schedule loop) — found by the browser check, fixed.
* Dead/illiquid tokens triggered 3 extra "stale data" requests every close — now retried only when exactly one candle is missing, max 2×.
* A token that never evaluated successfully dropped confirmations older than 45 min after a long outage — look-back now anchored to the time it was added.
* DexPaprika keyless plan only serves 24 h: request window made plan-aware; 4h now requires a key.
