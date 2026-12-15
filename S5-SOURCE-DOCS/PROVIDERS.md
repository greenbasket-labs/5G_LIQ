# Providers — configured capabilities and verification status

"Documented" = taken from the provider's public docs (read 2026-12-10). **"Live-tested" = NOT YET for every provider**: the build sandbox
blocks these hosts. Run `npm run verify-providers -- <MINT>` on your laptop; it writes `provider-verification-report.md` using the same
adapters and scheduler the app uses. Adapter parsing is unit-tested against the documented JSON shapes only.

| Provider | Role in app | Endpoints used | Documented limits / notes | Live-tested |
|---|---|---|---|---|
| **DexScreener** | pool discovery, price, liquidity, pair age; **batched** price refresh (≤30 mints / request) | `GET api.dexscreener.com/token-pairs/v1/solana/{mint}`, `GET …/tokens/v1/solana/{mint,mint,…}` | **No OHLCV/candle endpoint in the public API** → never used for candles. App spacing 500 ms. | No |
| **GeckoTerminal** (public, keyless) | discovery + **candles 15m / 1h / 4h** | `GET api.geckoterminal.com/api/v2/networks/solana/tokens/{mint}/pools`, `…/pools/{pool}/ohlcv/{minute\|hour}?aggregate=15\|1\|4&token={mint}&currency=usd&include_empty_intervals=false` | Free tier ≈30 calls/min (app spacing 2.2 s). `ohlcv_list` newest-first `[ts,o,h,l,c,v]`. Empty intervals omitted → shown as gaps. | No |
| **CoinGecko On-Chain** (optional key) | same API surface, higher limits | `api.coingecko.com/api/v3/onchain/…` (demo key, header `x-cg-demo-api-key`) or `pro-api.coingecko.com` (`x-cg-pro-api-key`) | Key stored in Credential Manager; header added in Rust. Demo-plan paths not re-confirmed against a live key. | No |
| **DexPaprika** | discovery + candles | `GET api.dexpaprika.com/networks/solana/pools/search?token_address=`, `…/pools/{pool}/ohlcv?start&end&interval&limit` | Docs: keyless = 1h/6h/12h/24h intervals and last 24 h only; **15m needs a key** (7-day window). No 4h → built from *complete* UTC groups of four 1h candles (needs key for >24h). OHLCV is described as a token0/token1 ratio, so the app checks the unit against spot and rejects inverted/mismatched series. Auth header form (`Authorization: <key>`) copied from your original project. | No |
| **DexPion** | **not implemented** | — | **No public website/API documentation could be found** (3 web searches + docs lookup). Writing an adapter blind would be a guess, so it is disabled and cannot be enabled. Send the API docs URL and the adapter slot (`src/js/providers/dexpion.js`) can be filled in. | n/a |

Fallback order (editable primary): discovery DexScreener → GeckoTerminal → DexPaprika; candles GeckoTerminal → CoinGecko → DexPaprika.
A dataset always comes whole from one provider; the signal records which. Known limitation: the unit check cannot tell an inverted series from a normal one when the spot price is within ≈0.6–1.7 USD.
