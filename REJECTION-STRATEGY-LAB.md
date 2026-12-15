# Rejection Strategy Lab — research module

This add-on is implemented as a separate, read-only strategy layer. It does not edit or replace HUNTER, TRADER-MIND, LPE, or HPE. Every strategy reads the same frozen, closed-candle scan and the already-confirmed HUNTER/TRADER-MIND liquidity detections. It does not fetch data itself, poll, or run in the background.

## Independent modules

- **Wick Rejection:** candle overlaps a confirmed line within a tolerance of max(0.08 ATR(14), 0.05% of the line), closes away from the line, and its body points away.
- **Sweep-and-Reclaim:** candle wick crosses beyond a confirmed line and the candle closes back on the original side.
- **Body Rejection:** candle opens across the line and its body closes back through it by more than the tolerance.
- **Two-Candle Rejection:** first closed candle tests the line; the next closed candle closes away from the line with a directional body.
- **Multi-Line Confluence:** two or more same-side confirmed detection lines are within 0.2 ATR(14), and a candle rejects the selected line in that cluster.

## Shared comparison calculation

For consistent comparison only: entry is the signal candle close; stop is 0.1 ATR(14) beyond the signal candle wick; TP1/TP2/TP3 are 1R/2R/3R. This is a transparent research convention and is not a live order instruction. No outcome or win rate is claimed by merely detecting a signal; outcomes need subsequent candles and a defined evaluation policy.

## Controls and limits

Each module has its own chart marker visibility toggle. The right panel shows its signal count and signal details. Toggling visibility does not change detection or calculations. Signals are derived from closed candles after the source liquidity line's confirmation marker. Existing engine outputs are treated as read-only inputs.

## Verification

Added unit tests cover wick rejection, shared R-multiple calculations, and prevention of pre-confirmation signals. Run `npm ci`, `npm test`, and `npm run build` on Windows. The new source archive was not built in the current environment because dependency installation timed out here; do not treat it as verified until those commands pass on the laptop.
