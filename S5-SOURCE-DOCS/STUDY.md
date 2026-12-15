# S5 liquidity history study (L / EQL / H / EQH only)

Separate from the desktop app. Reads candle history for 100+ tokens, detects S5 liquidity with the owner's rules (`study/s5.js`),
measures what price did after each sweep, and writes a PDF + a "snake" model JSON + an events CSV.

## Run (on a machine with internet)
    npm install
    # mints.txt = one Solana mint per line (100+). You choose them; the tool does not pick winners or losers for you.
    node study/run-study.mjs --fetch mints.txt --data data --tf 15m --max-candles 3000 --requested 100
    node study/run-study.mjs --data data --tf 15m --horizon 24 --out out --requested 100     # re-run without network
Candle files can also be supplied by hand: `data/<mint>__15m.json` or `.csv` (time,open,high,low,close,volume).
Output: `S5-liquidity-study.pdf`, `s5-snake-model.json` (schema `hunter-s5-snake/1`), `s5-events.csv`.

## What the snake is
For each class (L, EQL, H, EQH) and outcome (reclaimed / no_reclaim): the MEDIAN direction-adjusted price path over the next N candles
after the decision candle, with the 25-75% band, n, % of events ending in the expected direction (Wilson 95% CI) and the same
measure for ANY candle (baseline). It is a statistical summary, not a forecast. Classes with n < 30 are marked insufficient.
Failures (no reclaim) are kept: studying only winners would be survivorship bias.

## Honest status
- Unit-tested (`tests/s5.test.js`, `tests/study.test.js`): spec clauses, gap handling, direction, statistics, null result on random walks
  (no edge manufactured), planted-edge detection, CLI, mocked paging.
- NOT run on real market data (sandbox has no network). The demo PDF in the zip is SYNTHETIC random-walk data and is watermarked.
- `--fetch` (GeckoTerminal paging via before_timestamp) is tested only against a mock, never live.
- H/EQH = exact mirror of the low rules (assumption). Other assumptions are listed on page 2 of the PDF.
- S5 is NOT the Replay Lab engine (pivot 3/2, fixed 0.35%); the study uses S5 only, as instructed.
