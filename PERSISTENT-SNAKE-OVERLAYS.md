# Persistent chart history (DEV)

The normal Detector chart now loads immutable prior scan evidence for the same entered token/pool input and timeframe. Historical HUNTER/TRADER-MIND detections, derived rejection-strategy markers, three predictive Snake forecast bundles, and LPE/HPE projection snapshots are drawn using original candle timestamps. Historical overlays are thinner/dashed; the current scan remains visually stronger.

Each scan remains a separate SQLite `scans` record. Empty outputs from a later scan do not delete earlier evidence. LPE/HPE snapshots and their original projection paths are embedded in each scan record so later outcome updates cannot rewrite past chart evidence. Selecting a History row loads the other saved scans for that same input/timeframe.

S5 Historical Lab is a separate imported-file batch study, not a per-token Detector scan engine, and is not represented as a live chart forecast by this change.

Build/test note: this source archive must be validated on Windows with `npm ci`, `npm run build`, `npm test`, and `npm run tauri -- build` before installation. Confirm repeated scans and token switching in the running app.
