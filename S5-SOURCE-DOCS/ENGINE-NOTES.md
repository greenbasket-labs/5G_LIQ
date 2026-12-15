# How the existing HUNTER engine was understood (read before trusting signals)

Source: `Solana Replay Lab — Observation-Only Corrected`, `src/index.html` lines 143–354 (`LW.EQL`, "faithful port of … Equal Liquidity Hunter").
Copied **byte-for-byte** to `src/js/engine/hunter-eql.js` (test: identical bytes, SHA-256 `e34f1f4d…04dc`, and identical `analyze()` output vs. a fresh VM load of the original on 44 series).

* **Formation:** pivot lows (3 left / 2 right) and equal-low clusters (`eqTolPct` 0.35%) are *levels*. A **sweep** is a candle whose low pierces a level.
* **Confirmation:** the sweep must be **reclaimed** — a close back above the level on the sweep candle, or on one of the next two (i.e. up to the **third** candle). The engine marks a sweep `provisional` until the reclaim candle is closed (it receives the wall clock to know). Confirmed = `!provisional && score ≥ minScore (45)`, exactly the predicate in the engine's own `newSignals()`.
* **Not used:** a plain `L`/`H` pivot is *not* a signal. (The Replay Lab's separate "auto paper strategy" pivot trigger was deliberately **not** used; if you meant that one as the authority, tell me — it is a different rule set.)
* **Recency window:** the engine's convention is "reclaimed within the last 3 candles". The app uses that, widened to cover the time since its last evaluation (cap 24 candles) so an app restart/outage does not drop a confirmation, and anchored to the token's added-time for never-evaluated tokens.
* **Engine plan** (entry/stop/target) is stored and shown as *reference only*; the app takes no action on it.
* **Not verifiable here:** the Replay Lab comments mention a differential test against the original `LiquidityHunter.html`; neither file is in the ZIP, so equivalence to that upstream file could not be re-checked.
* **Gaps:** providers omit empty intervals; the engine indexes by position, so a gap shifts "n candles ago". Gaps are never filled; they are counted and shown on the token row and in each signal.
