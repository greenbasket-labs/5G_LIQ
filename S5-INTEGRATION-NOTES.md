# S5 Historical Liquidity Lab integration

- Added as a separate `S5 Historical Lab` tab; existing detector UI and engine modules are retained.
- S5 detector logic follows the supplied S5-Run-100 rules: 2-left/1-candidate/2-right pivot, Wilder ATR(14), max(0.35% price, 0.15 ATR) grouping tolerance, strict sweep, and reclaim window of sweep candle plus next two candles.
- Supports importing multiple historical candle CSV/JSON files, splitting gaps (no fabricated candles), excluding incomplete current candles, running multi-token event studies, exporting JSON/CSV, and browser Print/Save PDF.
- Statistical paths are historical median summaries, not live forecasts. n<30 is marked insufficient.
- The supplied ZIP's CLI network-fetch workflow is not wired into this browser tab. This version is import-driven; it does not automatically fetch 100 tokens. No background polling or auto-trading was added.
- Existing HUNTER, TRADER-MIND, LPE, HPE, predictive snakes, and five rejection strategies were not intentionally edited; App.tsx only adds tab navigation and the independent component import/render.
- Tauri identity is unique: `com.liquiditydetector.predictivehistorys5`.
