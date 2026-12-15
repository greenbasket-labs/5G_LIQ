# All-engine immutable chart history (DEV)

## Identity and retention
- The SQLite `scans` table remains the immutable scan ledger.
- Historical lookup is scoped to the exact entered token/pool input (case-insensitive) and timeframe.
- Each scan is returned independently with its original candles, HUNTER/TRADER-MIND detections, three predictive Snake bundles, and LPE/HPE snapshot/path fields.
- Empty result arrays are returned as empty evidence for that scan; the UI does not interpret them as deletion instructions.
- Rejection-strategy markers are deterministically re-derived from each scan's stored candles and detections.
- Historical paths and markers use original candle timestamps. Current scan paths remain visually stronger; historical paths are thinner/dashed.

## Engines covered by scan persistence
- HUNTER
- TRADER-MIND
- Snake Trend Predictor
- Liquidity Reversal Predictor
- Momentum Breakout Predictor
- LPE
- HPE
- Wick Rejection, Sweep-and-Reclaim, Body Rejection, Two-Candle Rejection, Multi-Line Confluence

LPE/HPE prediction snapshots and their chart paths are copied into the immutable scan record so later outcome updates cannot rewrite the historical chart evidence.

## S5 Statistical Snake distinction
The S5 Historical Lab in this source is an imported-file batch study, not a per-token live Detector scan engine. Its study outputs are not currently projected onto the normal Detector chart. This change does not invent per-token S5 forecasts or alter the S5 study methodology.

## Safety and validation
No signal formulas, scoring, thresholds, provider fetching, or trading functionality are changed. The source archive still requires Windows validation (`npm ci`, `npm run build`, `npm test`, then `npm run tauri -- build`) before installation. Historical overlay rendering must be verified in the running app with repeated scans and token switching.
