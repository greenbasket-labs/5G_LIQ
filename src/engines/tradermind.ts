// TRADER-MIND ENGINE — self-contained. Shares no code or state with HUNTER.
// Rules (approved): 3 left + 1 central + 3 right pivots; equal highs/lows grouped within 0.25 x ATR;
// matching pivots within 15 candles; liquidity pools; wick-and-reclaim sweeps.
import type { Candle, Detection, EvidenceCandle, MatchEvidence, PivotEvidence, Side } from './types';

export interface TraderMindParams { left: number; right: number; atrMult: number; maxGap: number; atrPeriod: number }
export const TRADER_MIND_DEFAULTS: TraderMindParams = { left: 3, right: 3, atrMult: 0.25, maxGap: 15, atrPeriod: 14 };

function tmAtr(c: readonly Candle[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(c.length).fill(null);
  if (c.length < period) return out;
  const tr = c.map((k, i) => (i === 0 ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - c[i - 1].c), Math.abs(k.l - c[i - 1].c))));
  let a = tr.slice(0, period).reduce((s, x) => s + x, 0) / period;
  out[period - 1] = a;
  for (let i = period; i < c.length; i++) { a = (a * (period - 1) + tr[i]) / period; out[i] = a; }
  return out;
}

function tmPivots(c: readonly Candle[], side: Side, left: number, right: number): number[] {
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

export function runTraderMind(candles: readonly Candle[], params: TraderMindParams = TRADER_MIND_DEFAULTS): Detection[] {
  const atr = tmAtr(candles, params.atrPeriod);
  const out: Detection[] = [];
  const price = (i: number, side: Side) => (side === 'low' ? candles[i].l : candles[i].h);
  const win = (i: number): EvidenceCandle[] => {
    const r: EvidenceCandle[] = [];
    for (let k = Math.max(0, i - params.left); k <= Math.min(candles.length - 1, i + params.right); k++)
      r.push({ idx: k, t: candles[k].t, o: candles[k].o, h: candles[k].h, l: candles[k].l, c: candles[k].c });
    return r;
  };

  for (const side of ['low', 'high'] as Side[]) {
    // Group pivots: a pivot joins a group when it matches the group's most recent member
    // (price within atrMult x ATR at the later pivot, and no more than maxGap candles apart).
    const groups: { idxs: number[]; matches: MatchEvidence[] }[] = [];
    for (const p of tmPivots(candles, side, params.left, params.right)) {
      const a = atr[p];
      let joined = false;
      if (a !== null) {
        for (let gi = groups.length - 1; gi >= 0 && !joined; gi--) {
          const g = groups[gi];
          const m = g.idxs[g.idxs.length - 1];
          const diff = Math.abs(price(p, side) - price(m, side));
          const atrTerm = params.atrMult * a;
          if (p - m <= params.maxGap && diff <= atrTerm) {
            g.idxs.push(p);
            g.matches.push({ idx: p, comparedToIdx: m, diff, tolerance: atrTerm, pctTerm: null, atrTerm, maxGap: params.maxGap });
            joined = true;
          }
        }
      }
      if (!joined) groups.push({ idxs: [p], matches: [] });
    }

    for (const g of groups) {
      if (g.idxs.length < 2) continue; // a pool needs 2+ matching pivots
      const levelIdx = g.idxs.reduce((best, i) => (side === 'low' ? (price(i, side) < price(best, side) ? i : best) : price(i, side) > price(best, side) ? i : best));
      const level = price(levelIdx, side);
      const first = g.idxs[0];
      const last = g.idxs[g.idxs.length - 1];
      const confirmIdx = last + params.right;
      const pivots: PivotEvidence[] = g.idxs.map((i) => ({ idx: i, t: candles[i].t, price: price(i, side), atr: atr[i] }));
      const seen = new Set<number>();
      const ev: EvidenceCandle[] = [];
      for (const i of g.idxs) for (const c of win(i)) if (!seen.has(c.idx)) { seen.add(c.idx); ev.push(c); }
      ev.sort((x, y) => x.idx - y.idx);
      const poolId = `TM-POOL-${side}-${first}-${last}`;
      const baseParams = { ...params } as unknown as Record<string, number>;
      out.push({
        id: poolId, engine: 'TRADER_MIND', side, kind: 'POOL', level, firstIdx: first, lastIdx: last, markerIdx: last,
        evidence: {
          rule: `${params.left}/${params.right} pivots, grouped within ${params.atrMult} x ATR(${params.atrPeriod}) and ${params.maxGap} candles; pool level = most extreme member`,
          pivots, matches: g.matches, params: baseParams, candles: ev,
        },
      });

      // Wick-and-reclaim: after the pool is confirmed, a candle's wick passes the level and the SAME candle closes back inside.
      for (let k = confirmIdx + 1; k < candles.length; k++) {
        const c = candles[k];
        const swept = side === 'high' ? c.h > level && c.c < level : c.l < level && c.c > level;
        if (!swept) continue;
        const wick = side === 'high' ? c.h - level : level - c.l;
        out.push({
          id: `TM-SWEEP-${side}-${first}-${last}-${k}`, engine: 'TRADER_MIND', side, kind: 'SWEEP', level,
          firstIdx: last, lastIdx: k, markerIdx: k,
          evidence: {
            rule: `Wick-and-reclaim: ${side === 'high' ? 'high above' : 'low below'} pool level, close back ${side === 'high' ? 'below' : 'above'} it on the same candle`,
            pivots, matches: g.matches, params: baseParams,
            candles: [...win(k)],
            note: `Pool ${poolId}. Wick beyond level by ${wick}; candle ${k} closed at ${c.c}.`,
          },
        });
      }
    }
  }
  return out.sort((a, b) => a.markerIdx - b.markerIdx);
}
