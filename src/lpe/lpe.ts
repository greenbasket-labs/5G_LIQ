// LIQUIDITY PROJECTION ENGINE (LPE) — independent of HUNTER and TRADER-MIND.
// It imports only shared data TYPES and reads already-detected liquidity as plain data. It never calls or changes an engine.
import type { Candle, Detection } from '../engines/types';

export type LpeDirection = 'BULLISH' | 'BEARISH';
export type LpeStatus = 'VALID' | 'INVALIDATED' | 'TARGET REACHED' | 'EXPIRED';

export interface LpeParams {
  atrPeriod: number; expiryBars: number; sweepLookback: number; stopBuffer: number; sweepDepth: number;
  minTargetAtr: number; minStopAtr: number; maxStopAtr: number; fallbackStopAtr: number; confluenceAtr: number;
}
export const LPE_DEFAULTS: LpeParams = {
  atrPeriod: 14, expiryBars: 24, sweepLookback: 10, stopBuffer: 0.3, sweepDepth: 0.15,
  minTargetAtr: 0.5, minStopAtr: 0.5, maxStopAtr: 3, fallbackStopAtr: 1, confluenceAtr: 0.25,
};

export interface Prediction {
  id?: number; scanId?: number | null; createdAt: string; pool: string; timeframe: string;
  engine?: 'LPE' | 'HPE';
  hpe?: { probability: number; samples: number; horizonHours: number; studyId: number | null; levelClass: string; bucket: number };
  direction: LpeDirection; entryPrice: number; target: number; stop: number; atr: number;
  createdT: number; expiryBars: number;
  basis: { mode: 'SWEEP' | 'DRAW'; targetId: string; stopId: string | null; sweepId: string | null };
  params: Record<string, number>;
  status: LpeStatus; barsElapsed: number; resolvedT: number | null; resolvedPrice: number | null; note: string;
}
export type Proposal = Pick<Prediction, 'direction' | 'entryPrice' | 'target' | 'stop' | 'atr' | 'createdT' | 'expiryBars' | 'basis' | 'params'>;

/** Wilder ATR, last value only (LPE keeps its own copy; it shares nothing with the engines). */
export function lpeLastAtr(c: readonly Candle[], period: number): number | null {
  if (c.length < period) return null;
  const tr = c.map((k, i) => (i === 0 ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - c[i - 1].c), Math.abs(k.l - c[i - 1].c))));
  let a = tr.slice(0, period).reduce((s, x) => s + x, 0) / period;
  for (let i = period; i < c.length; i++) a = (a * (period - 1) + tr[i]) / period;
  return a;
}

/** True once price has traded through the level after it formed (liquidity already taken). */
function isTaken(d: Detection, candles: readonly Candle[]): boolean {
  for (let k = d.lastIdx + 1; k < candles.length; k++) if (d.side === 'high' ? candles[k].h >= d.level : candles[k].l <= d.level) return true;
  return false;
}

interface Cand { id: string; engine: string; side: 'high' | 'low'; level: number; weight: number }

/**
 * Rules (LPE v1):
 * 1. Liquidity levels = detections that have not been traded through since they formed. Equal/pool levels weigh 2, single levels 1,
 *    +1 when the other engine has a same-side level within confluenceAtr x ATR.
 * 2. SWEEP mode: a wick-and-reclaim sweep within the last sweepLookback candles sets direction (low sweep = bullish, high sweep = bearish).
 *    Target = best-scoring untaken level on the opposite side of price. Stop = swept extreme -/+ stopBuffer x ATR.
 * 3. DRAW mode (no recent sweep): price is drawn to the best level, score = weight / max(distance in ATR, 0.5). Direction follows it.
 *    Stop = nearest untaken level on the other side -/+ stopBuffer x ATR when it lies minStopAtr..maxStopAtr ATR away, else fallbackStopAtr x ATR.
 * 4. No projection if the target is closer than minTargetAtr x ATR or the stop is on the wrong side of price.
 */
export function buildProjection(candles: readonly Candle[], detections: readonly Detection[], params: LpeParams = LPE_DEFAULTS): Proposal | null {
  const n = candles.length;
  const atr = lpeLastAtr(candles, params.atrPeriod);
  if (!atr || n < params.atrPeriod + 1) return null;
  const P = candles[n - 1].c;

  const base: Cand[] = detections
    .filter((d) => d.kind !== 'SWEEP' && !isTaken(d, candles))
    .map((d) => ({ id: d.id, engine: d.engine, side: d.side, level: d.level, weight: d.kind === 'EQH' || d.kind === 'EQL' || d.kind === 'POOL' ? 2 : 1 }));
  const cands = base.map((c) => ({
    ...c,
    weight: c.weight + (base.some((o) => o.engine !== c.engine && o.side === c.side && Math.abs(o.level - c.level) <= params.confluenceAtr * atr) ? 1 : 0),
  }));
  const up = cands.filter((c) => c.side === 'high' && c.level > P);
  const down = cands.filter((c) => c.side === 'low' && c.level < P);
  const score = (c: Cand) => c.weight / Math.max(Math.abs(c.level - P) / atr, 0.5);
  const best = (a: Cand[]) => a.reduce<Cand | null>((b, c) => (!b || score(c) > score(b) ? c : b), null);

  const buf = params.stopBuffer * atr;
  const sweep = detections
    .filter((d) => d.kind === 'SWEEP' && d.markerIdx >= n - 1 - params.sweepLookback)
    .reduce<Detection | null>((b, d) => (!b || d.markerIdx > b.markerIdx ? d : b), null);

  let direction: LpeDirection, target: Cand | null, stop: number, stopId: string | null = null, sweepId: string | null = null, mode: 'SWEEP' | 'DRAW';
  if (sweep) {
    mode = 'SWEEP'; sweepId = sweep.id;
    direction = sweep.side === 'low' ? 'BULLISH' : 'BEARISH';
    target = best(direction === 'BULLISH' ? up : down);
    const sc = candles[sweep.markerIdx];
    stop = direction === 'BULLISH' ? sc.l - buf : sc.h + buf;
  } else {
    mode = 'DRAW';
    const u = best(up), d = best(down);
    if (!u && !d) return null;
    if (u && d) {
      const su = score(u), sd = score(d);
      direction = su !== sd ? (su > sd ? 'BULLISH' : 'BEARISH') : (u.level - P <= P - d.level ? 'BULLISH' : 'BEARISH');
    } else direction = u ? 'BULLISH' : 'BEARISH';
    target = direction === 'BULLISH' ? u : d;
    const opp = direction === 'BULLISH' ? down : up;
    const near = opp.reduce<Cand | null>((b, c) => (!b || Math.abs(c.level - P) < Math.abs(b.level - P) ? c : b), null);
    const dist = near ? Math.abs(near.level - P) / atr : 0;
    if (near && dist >= params.minStopAtr && dist <= params.maxStopAtr) {
      stopId = near.id; stop = direction === 'BULLISH' ? near.level - buf : near.level + buf;
    } else stop = direction === 'BULLISH' ? P - params.fallbackStopAtr * atr : P + params.fallbackStopAtr * atr;
  }
  if (!target) return null;
  if (Math.abs(target.level - P) < params.minTargetAtr * atr) return null;
  if (direction === 'BULLISH' ? stop >= P : stop <= P) return null;
  return {
    direction, entryPrice: P, target: target.level, stop, atr, createdT: candles[n - 1].t, expiryBars: params.expiryBars,
    basis: { mode, targetId: target.id, stopId, sweepId }, params: { ...params },
  };
}

export interface Outcome { status: LpeStatus; barsElapsed: number; resolvedT: number | null; resolvedPrice: number | null; note: string }

/** Judge a prediction against closed candles after its creation. Wicks count. Same-candle stop+target = INVALIDATED (conservative). */
export function evaluate(p: Pick<Prediction, 'direction' | 'target' | 'stop' | 'createdT' | 'expiryBars'>, candles: readonly Candle[]): Outcome {
  const after = candles.filter((c) => c.t > p.createdT);
  const bull = p.direction === 'BULLISH';
  const interval = candles.length > 1 ? candles[1].t - candles[0].t : 0;
  let note = '';
  if (after.length && interval && after[0].t > p.createdT + interval) note = 'Gap in candle data after creation; judged on the candles available.';
  for (let i = 0; i < after.length && i < p.expiryBars; i++) {
    const c = after[i];
    const stopHit = bull ? c.l <= p.stop : c.h >= p.stop;
    const targetHit = bull ? c.h >= p.target : c.l <= p.target;
    if (stopHit) return { status: 'INVALIDATED', barsElapsed: i + 1, resolvedT: c.t, resolvedPrice: p.stop, note: targetHit ? 'Stop and target touched in the same candle; counted as invalidated.' : note };
    if (targetHit) return { status: 'TARGET REACHED', barsElapsed: i + 1, resolvedT: c.t, resolvedPrice: p.target, note };
  }
  if (after.length >= p.expiryBars) {
    const c = after[p.expiryBars - 1];
    return { status: 'EXPIRED', barsElapsed: p.expiryBars, resolvedT: c.t, resolvedPrice: c.c, note };
  }
  return { status: 'VALID', barsElapsed: after.length, resolvedT: null, resolvedPrice: null, note };
}

/**
 * Liquidity-routed "snake" path from the latest candle to the target. Built from the same detections the engines produced:
 *  - a liquidity sweep first (DRAW mode): the path goes to the NEAREST untaken opposite-side level (a low for bullish, a high for bearish),
 *    pushes sweepDepth x ATR through it, then reverses toward the target. The stop sits beyond that sweep so the planned wick cannot trigger it;
 *  - up to two untaken same-side levels between price and target become pause points on the way;
 *  - each leg is eased (cosine) so the path stalls at every level, with a small wave that is zero at each waypoint.
 * Values are clamped between the stop and the target. Drawn while VALID, or on the scan the prediction was created on.
 * It is a schematic route to the target, not a price forecast; accuracy is judged only by the recorded outcomes.
 */
export function buildPath(
  p: Prediction, candles: readonly Candle[], atr: number | null, detections: readonly Detection[] = [],
): { t: number; value: number }[] | null {
  const n = candles.length;
  if (!n || !atr) return null;
  const last = candles[n - 1];
  if (p.status !== 'VALID' && p.createdT !== last.t) return null;
  const interval = n > 1 ? last.t - candles[n - 2].t : 900;
  const remaining = p.status === 'VALID' ? Math.max(2, p.expiryBars - p.barsElapsed) : p.expiryBars;
  const bull = p.direction === 'BULLISH';
  const sign = bull ? 1 : -1;
  const P0 = last.c;

  const live = detections.filter((d) => d.kind !== 'SWEEP' && !isTaken(d, candles));
  const mids = live
    .filter((d) => d.side === (bull ? 'high' : 'low') && sign * (d.level - P0) > 0.15 * atr && sign * (p.target - d.level) > 0.15 * atr)
    .map((d) => d.level)
    .sort((x, y) => sign * x - sign * y)
    .filter((v, i, a) => i === 0 || Math.abs(v - a[i - 1]) > 0.15 * atr)
    .slice(0, 2);
  const depth = (p.params?.sweepDepth ?? 0.15) * atr;
  const span = Math.abs(P0 - p.stop);
  const guard = 0.05 * span;
  // A prediction made right after a real sweep has already had its sweep, so it only rallies/falls. Otherwise sweep the nearest level first.
  const grab = p.basis?.mode === 'SWEEP' ? undefined : live
    .filter((d) => d.side === (bull ? 'low' : 'high') && sign * (P0 - d.level) >= 0.05 * atr && sign * (d.level - sign * depth - p.stop) > guard)
    .map((d) => d.level)
    .sort((x, y) => Math.abs(x - P0) - Math.abs(y - P0))[0];

  const way: number[] = [P0, ...(grab !== undefined ? [grab - sign * depth] : []), ...mids, p.target];
  while (way.length > 2 && (way.length - 1) * 2 > remaining) way.splice(1, 1); // not enough time left: drop pause points
  const legs = way.slice(1).map((v, i) => Math.abs(v - way[i]));
  const total = legs.reduce((a, b) => a + b, 0) || 1;
  const H = Math.max(legs.length * 2, Math.min(remaining, Math.max(6, Math.ceil(total / (0.35 * atr)))));
  const bars = legs.map((l) => Math.max(2, Math.floor((H * l) / total)));
  bars[bars.length - 1] += H - bars.reduce((a, b) => a + b, 0);
  while (bars.reduce((a, b) => a + b, 0) > H) bars[bars.indexOf(Math.max(...bars))] -= 1;

  const amp = Math.min(0.12 * atr, 0.2 * span);
  const out: { t: number; value: number }[] = [{ t: last.t, value: P0 }];
  let k = 0;
  way.slice(1).forEach((to, i) => {
    const from = way[i];
    for (let j = 1; j <= bars[i]; j++) {
      const f = j / bars[i];
      let v = from + (to - from) * (0.5 - 0.5 * Math.cos(Math.PI * f)) + amp * Math.sin(Math.PI * f) * Math.sin((2 * Math.PI * j) / 3);
      v = bull ? Math.min(Math.max(v, p.stop + guard), p.target) : Math.max(Math.min(v, p.stop - guard), p.target);
      out.push({ t: last.t + (++k) * interval, value: v });
    }
  });
  return out;
}

export interface Accuracy { total: number; open: number; target: number; invalidated: number; expired: number; hitRate: number | null }
export function accuracy(list: readonly Pick<Prediction, 'status'>[]): Accuracy {
  const c = (s: LpeStatus) => list.filter((p) => p.status === s).length;
  const target = c('TARGET REACHED'), invalidated = c('INVALIDATED'), expired = c('EXPIRED'), closed = target + invalidated + expired;
  return { total: list.length, open: c('VALID'), target, invalidated, expired, hitRate: closed ? target / closed : null };
}
