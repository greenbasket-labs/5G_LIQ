// HUNTER ENGINE — self-contained. Shares no code or state with TRADER-MIND.
// Rules (approved): 2 left + 1 central + 2 right (S5). Both right candles must be closed.
// Tolerance = Max(0.35% of price, 0.15 x ATR(14)). One qualifying pivot = L/H, two or more matching = EQL/EQH.
import type { Candle, Detection, EvidenceCandle, MatchEvidence, PivotEvidence, Side } from './types';

export interface HunterParams { left: number; right: number; pct: number; atrMult: number; atrPeriod: number }
export const HUNTER_DEFAULTS: HunterParams = { left: 2, right: 2, pct: 0.0035, atrMult: 0.15, atrPeriod: 14 };

// Wilder ATR: seeded with the simple mean of the first `period` true ranges.
function hunterAtr(c: readonly Candle[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(c.length).fill(null);
  if (c.length < period) return out;
  const tr = c.map((k, i) => (i === 0 ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - c[i - 1].c), Math.abs(k.l - c[i - 1].c))));
  let a = tr.slice(0, period).reduce((s, x) => s + x, 0) / period;
  out[period - 1] = a;
  for (let i = period; i < c.length; i++) { a = (a * (period - 1) + tr[i]) / period; out[i] = a; }
  return out;
}

// Strict pivot: central extreme is beyond ALL neighbours. Only closed candles are ever passed in,
// so a pivot is only confirmed once its `right` candles exist and are closed.
function hunterPivots(c: readonly Candle[], side: Side, left: number, right: number): number[] {
  const res: number[] = [];
  for (let i = left; i < c.length - right; i++) {
    let ok = true;
    const v = side === 'low' ? c[i].l : c[i].h;
    for (let k = 1; k <= left && ok; k++) ok = side === 'low' ? v < c[i - k].l : v > c[i - k].h;
    for (let k = 1; k <= right && ok; k++) ok = side === 'low' ? v < c[i + k].l : v > c[i + k].h;
    if (ok) res.push(i);
  }
  return res;
}

export function runHunter(candles: readonly Candle[], params: HunterParams = HUNTER_DEFAULTS): Detection[] {
  const atr = hunterAtr(candles, params.atrPeriod);
  const out: Detection[] = [];
  const price = (i: number, side: Side) => (side === 'low' ? candles[i].l : candles[i].h);

  for (const side of ['low', 'high'] as Side[]) {
    const groups: { idxs: number[]; matches: MatchEvidence[] }[] = [];
    for (const p of hunterPivots(candles, side, params.left, params.right)) {
      const a = atr[p]; // ATR measured at the later pivot
      let joined = false;
      if (a !== null) {
        for (const g of groups) {
          const anchor = g.idxs[0]; // price of the earlier (anchor) pivot
          const pctTerm = params.pct * price(anchor, side);
          const atrTerm = params.atrMult * a;
          const tolerance = Math.max(pctTerm, atrTerm);
          const diff = Math.abs(price(p, side) - price(anchor, side));
          if (diff <= tolerance) {
            g.idxs.push(p);
            g.matches.push({ idx: p, comparedToIdx: anchor, diff, tolerance, pctTerm, atrTerm, maxGap: null });
            joined = true;
            break;
          }
        }
      }
      if (!joined) groups.push({ idxs: [p], matches: [] });
    }

    for (const g of groups) {
      const multi = g.idxs.length >= 2;
      const kind = side === 'low' ? (multi ? 'EQL' : 'L') : multi ? 'EQH' : 'H';
      const first = g.idxs[0];
      const last = g.idxs[g.idxs.length - 1];
      const pivots: PivotEvidence[] = g.idxs.map((i) => ({ idx: i, t: candles[i].t, price: price(i, side), atr: atr[i] }));
      const seen = new Set<number>();
      const ev: EvidenceCandle[] = [];
      for (const i of g.idxs) {
        for (let k = i - params.left; k <= i + params.right; k++) {
          if (!seen.has(k)) { seen.add(k); ev.push({ idx: k, t: candles[k].t, o: candles[k].o, h: candles[k].h, l: candles[k].l, c: candles[k].c }); }
        }
      }
      ev.sort((x, y) => x.idx - y.idx);
      out.push({
        id: `HUNTER-${kind}-${first}-${last}`, engine: 'HUNTER', side, kind, level: price(first, side),
        firstIdx: first, lastIdx: last, markerIdx: last,
        evidence: {
          rule: `S5: ${params.left} left + central + ${params.right} right, strict ${side} pivot; tolerance = max(${(params.pct * 100).toFixed(2)}% of price, ${params.atrMult} x ATR(${params.atrPeriod}))`,
          pivots, matches: g.matches,
          params: { ...params } as unknown as Record<string, number>, candles: ev,
        },
      });
    }
  }
  return out.sort((a, b) => a.markerIdx - b.markerIdx);
}
