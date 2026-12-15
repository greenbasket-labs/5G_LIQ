# Predictive Snake Engines (research-only)

This addition introduces three independent closed-candle forecast modules:
- Snake Trend Predictor: short-window linear regression direction.
- Liquidity Reversal Predictor: recent range location and last-candle sweep/reclaim context.
- Momentum Breakout Predictor: recent candle-body pressure and range compression.

Each module produces a solid main projected snake and a dashed opposite-direction alternative. The chart overlays are independent of HUNTER, TRADER-MIND, LPE, HPE and the five rejection strategies.

The score shown is a heuristic ranking score from 0–100. It is NOT a calibrated probability, win rate, or guarantee. No strategy submits orders or accesses a wallet. Forecasts use only the closed candles supplied by the manual SCAN. At least 24 closed candles are required.

Entry is the latest closed candle close. Stops use recent swing extremes with an ATR buffer; TP1/TP2/TP3 are 1R/2R/3R research reference levels. Validate each engine with out-of-sample historical tests before relying on it.
