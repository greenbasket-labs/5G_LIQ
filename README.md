# Solana Liquidity Detector (Windows desktop)

Manual, read-only liquidity scanner for Solana tokens. Two independent engines (HUNTER, TRADER-MIND) analyse the same candle series and draw on one shared candlestick chart. Windows only. No trading, wallet, signing, background scanning or polling code exists in this project.

## Build the installers (Windows 10/11 x64)
Prerequisites: Node 20+, Rust (stable, MSVC toolchain), WebView2 (preinstalled on Windows 11).

    npm ci
    npm test
    npx tauri build

Output: `src-tauri/target/release/bundle/msi/*.msi` and `.../nsis/*.exe`.
No Windows machine? Push to GitHub and run the **Build Windows installers** workflow (Actions tab); both installers are attached as an artifact.

Development: `npx tauri dev`.

## Using it
1. Paste a Solana token mint (the most liquid pool is picked automatically) or a pool address.
2. Choose 15M or 1H, choose a provider (DexPaprika is the default), press **SCAN**.
3. Toggle HUNTER / TRADER-MIND independently above the chart. Click a detection for its evidence.
4. **History** reopens any past scan exactly as saved (candles, detections, evidence, parameters).
Settings: provider, optional API keys (Windows Credential Manager), connection test, engine parameters.

## Architecture
- `src/engines/hunter.ts`, `src/engines/tradermind.ts`: self-contained engines (own ATR, own pivots). They share only data types.
- `src/series.ts`: normalizes, drops the still-forming candle, freezes ONE series and hashes it. Both engines receive that same frozen array.
- `src/providers/`: DexPaprika and GeckoTerminal adapters. One provider per scan, used for pool lookup and candles.
- `src-tauri/src/main.rs`: HTTP to the two provider hosts only, Credential Manager (`keyring`), SQLite history in the app data folder.
- Chart: one candlestick series; each detection is a line series coloured per engine plus markers; the ON/OFF switch only changes visibility.

## Approved rule interpretations (change only with approval)
HUNTER: strict 2-left/2-right pivot (S5); only closed candles; tolerance = max(0.35% of the earlier pivot's price, 0.15 x ATR(14) at the later pivot); a pivot joins the first group whose earliest pivot it matches; 1 = L/H, 2+ = EQL/EQH; no distance limit; highs mirror lows; display level = earliest pivot price.
TRADER-MIND: strict 3/3 pivots; pivots group when within 0.25 x ATR(14) (at the later pivot) of the group's most recent member and at most 15 candles after it; pool = 2+ pivots, level = most extreme member; sweep = a candle after pool confirmation whose wick passes the level and which closes back inside on the same candle (every such candle is recorded).
ATR is Wilder's, seeded with the mean of the first 14 true ranges; pivots before ATR exists are never matched.

## Notes
- DexPaprika's keyless tier limits OHLCV history; if a scan returns too few candles the app says so. A key may extend history.
- A GeckoTerminal key is treated as a CoinGecko Pro key.
- Provider endpoints and limits change; adapters tolerate field-name variations but verify against current docs if a provider starts failing.

## Liquidity Projection Engine (LPE)
A third, independent feature. `src/lpe/lpe.ts` imports only shared data types, never HUNTER or TRADER-MIND code, and reads their finished detections as plain data. HUNTER, TRADER-MIND and their tests are unchanged.

Shows only: direction (bullish/bearish), one target, one stop/invalidation price, and status VALID / INVALIDATED / TARGET REACHED / EXPIRED, plus a blue projected path ahead of the latest candle. The **LPE ON/OFF** toggle sits beside the engine toggles and shows or hides the path and readout.

Rules (LPE v1; defaults in `LPE_DEFAULTS`, recorded with every prediction):
- Liquidity levels are detections not yet traded through. Equal/pool levels weigh 2, single levels 1, +1 when the other engine has a same-side level within 0.25 x ATR(14).
- **Sweep mode:** a wick-and-reclaim sweep within the last 10 candles sets direction (low sweep = bullish, high sweep = bearish). Target = best level on the opposite side; stop = swept extreme -/+ 0.3 x ATR.
- **Draw mode:** otherwise price is drawn to the level with the best weight / max(distance in ATR, 0.5). Stop = nearest untaken opposite-side level -/+ 0.3 x ATR if it is 0.5-3 ATR away, else 1 x ATR from price.
- No prediction when the target is under 0.5 ATR away or no level exists (the readout says "no setup").
- Outcomes use wicks. Stop and target in the same candle count as INVALIDATED. A prediction expires after 24 closed candles.

History and accuracy: every prediction is stored in the local database. Because scanning is manual, an open prediction is settled the next time you SCAN the same pool and timeframe (using the new candles); until then it stays VALID. While one is open, new scans of that pool/timeframe reuse it instead of creating another. **Record** on the LPE readout lists all predictions and their outcomes, including failed ones, with hit rate = target reached / all closed predictions.

**The snake path.** A liquidity-routed route to the target built from the same L/H, EQL/EQH, pool and sweep detections. Bullish: it first goes to the NEAREST untaken low (L/EQL/pool low), pushes 0.15 x ATR through it (the sweep), then rallies, pausing at up to two untaken highs on the way. Bearish mirrors this with the nearest high. The stop sits 0.3 x ATR beyond that level, so the planned sweep cannot trigger it. If the prediction was made right after a real sweep, that sweep has already happened and the path just moves to the target. Each leg is eased so the path stalls at every level, a small wave (zero at each waypoint) gives the snake feel, and values stay between the stop and the target. It is a schematic route, not a price forecast; the Record view is the judge of accuracy.

## History Prediction Engine (HPE)
A second, separate predictor with its own toggle (purple), readout and Record. It predicts from measured base rates instead of rules of thumb.

**Study (the "100+ tokens" part).** HPE > Study: paste 100 or more Solana token mints and press Run. For each token the app fetches the selected timeframe's history from the selected provider (one pool lookup + one candle request, paced for rate limits), runs HUNTER and TRADER-MIND on it, and records every L/H, EQL/EQH and pool level at the moment it became known (the candle its last pivot was confirmed, so there is no look-ahead). For each level it measures whether price reached it within 3, 6, 12 and 24 hours and how far price moved against it first. Results are pooled into cells (side, level class, distance in ATR, horizon) and stored locally. The study runs once, only while its window is open and only when you press Run; there is no background run. Levels already traded through, and samples without a fully observed horizon, are excluded.

**Prediction.** On SCAN, every untaken level at least 0.5 ATR from price is looked up in the latest study for the scan's timeframe. A level qualifies at the shortest horizon whose cell has 30+ samples and a shrunk reach probability of at least 55%. The qualifying level with the highest probability becomes the target (high-side = bullish, low-side = bearish); expiry = that horizon; stop = the 80th percentile adverse move seen before past successes in that cell (0.5-3 ATR). Readout shows direction, target, stop and status only; Record also shows the predicted probability against the actual outcomes. With no study for the timeframe the readout says so and nothing is predicted.

Notes: base rates describe the tokens you studied, not the future; "reached" means price touched the level, not that it reversed there. Outcomes use the same judging rules as LPE and are stored in the same history table, tagged HPE. Changing the engine parameters in Settings changes which levels exist, so run a new study after changing them.


## Immutable predictive scan history

Each manual SCAN now stores the exact three predictive forecast bundles (main and alternative paths, colours, heuristic scores, entry/stop/targets, rationale and projected points) inside that scan's SQLite record alongside its frozen closed-candle series. History is append-only: each scan inserts a new row, and later scans do not update earlier rows. The History dialog lists saved scans without a 300-row display cap, shows how many forecast engines were saved, and provides **View prediction** (restore the original candles and exact saved forecast paths) and **Rescan token** (load the saved address/provider/timeframe into the controls for a fresh manual scan). No background polling or automatic trading is added.

Older scan records created before this feature have no stored forecast snapshot; when opened, their forecasts are reconstructed from their original stored candles and labelled by the UI as the currently displayed forecast set.
