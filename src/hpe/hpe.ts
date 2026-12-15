// HISTORY PREDICTION ENGINE (HPE) — independent of HUNTER, TRADER-MIND and LPE logic.
// Predicts from measured base rates: "how often did a level like this get reached within 3/6/12/24 hours, across 100+ tokens?"
// This file imports only shared data types. It reads detections as plain data.
import type { Candle, Detection, Kind, Side } from '../engines/types';

export const HORIZON_HOURS = [3, 6, 12, 24] as const;
export const BUCKET_EDGES = [0.5, 1, 2, 4]; // distance to the level in ATR: <0.5, 0.5-1, 1-2, 2-4, 4+
export const BUCKET_LABELS = ['<0.5', '0.5–1', '1–2', '2–4', '4+'];
export const bucketOf = (distAtr: number) => { let i = 0; while (i < BUCKET_EDGES.length && distAtr >= BUCKET_EDGES[i]) i++; return i; };

export type LevelClass = 'SINGLE' | 'EQUAL' | 'POOL';
export const classOf = (k: Kind): LevelClass | null => (k === 'L' || k === 'H' ? 'SINGLE' : k === 'EQL' || k === 'EQH' ? 'EQUAL' : k === 'POOL' ? 'POOL' : null);

export interface HpeParams {
  atrPeriod: number; minSamples: number; minProbability: number; minTargetAtr: number; shrinkK: number;
  minStopAtr: number; maxStopAtr: number; fallbackStopAtr: number;
}
export const HPE_DEFAULTS: HpeParams = { atrPeriod: 14, minSamples: 30, minProbability: 0.55, minTargetAtr: 0.5, shrinkK: 20, minStopAtr: 0.5, maxStopAtr: 3, fallbackStopAtr: 1 };

export interface StudyCell { side: Side; cls: LevelClass; bucket: number; hours: number; n: number; hit: number; maeQ80: number | null }
export interface Study {
  id?: number; createdAt: string; provider: string; timeframe: string;
  tokensRequested: number; tokensOk: number; tokensFailed: number; samples: number; cells: StudyCell[];
}
export const cellKey = (side: Side, cls: LevelClass, bucket: number, hours: number) => `${side}|${cls}|${bucket}|${hours}`;

export function atrSeries(c: readonly Candle[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(c.length).fill(null);
  if (c.length < period) return out;
  const tr = c.map((k, i) => (i === 0 ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - c[i - 1].c), Math.abs(k.l - c[i - 1].c))));
  let a = tr.slice(0, period).reduce((s, x) => s + x, 0) / period;
  out[period - 1] = a;
  for (let i = period; i < c.length; i++) { a = (a * (period - 1) + tr[i]) / period; out[i] = a; }
  return out;
}

/** HPE's own level definition: the most extreme confirmed pivot of the detection (lowest low / highest high). */
export function levelOf(d: Detection, upTo = Infinity): { level: number; idx: number } {
  const ps = d.evidence.pivots.filter((_, i) => i <= upTo);
  if (!ps.length) return { level: d.level, idx: d.firstIdx };
  return ps.reduce((b, p) => ((d.side === 'low' ? p.price < b.level : p.price > b.level) ? { level: p.price, idx: p.idx } : b), { level: ps[0].price, idx: ps[0].idx });
}

/** Strictly traded through since the level formed. */
export function tradedThrough(candles: readonly Candle[], side: Side, level: number, fromIdx: number, toIdx: number): boolean {
  for (let k = fromIdx + 1; k <= toIdx; k++) if (side === 'high' ? candles[k].h > level : candles[k].l < level) return true;
  return false;
}

export function pooledRate(study: Study, hours: number): { n: number; hit: number; rate: number | null } {
  let n = 0, hit = 0;
  for (const c of study.cells) if (c.hours === hours) { n += c.n; hit += c.hit; }
  return { n, hit, rate: n ? hit / n : null };
}
/** Reach probability for a cell, shrunk toward the pooled rate at the same horizon so thin cells are not trusted. */
export function probability(study: Study, cell: StudyCell, k: number): number {
  const pooled = pooledRate(study, cell.hours);
  const p0 = pooled.rate ?? 0.5;
  return (cell.hit + k * p0) / (cell.n + k);
}

export interface HpeProposal {
  direction: 'BULLISH' | 'BEARISH'; entryPrice: number; target: number; stop: number; atr: number; createdT: number; expiryBars: number;
  probability: number; samples: number; horizonHours: number; levelClass: LevelClass; bucket: number; targetId: string;
}

/**
 * Rules (HPE v1): every untaken level at least minTargetAtr from price is looked up in the study by side, class, distance bucket and horizon.
 * A level qualifies at the SHORTEST horizon whose cell has >= minSamples and shrunk probability >= minProbability.
 * The qualifying level with the highest probability becomes the target (high-side = bullish, low-side = bearish); ties go to the shorter horizon.
 * Expiry = that horizon. Stop = the 80th percentile of the adverse move seen before the level was reached in that cell (clamped to
 * minStopAtr..maxStopAtr), so about 80% of past successes would not have touched it.
 */
export function buildHpeProjection(
  candles: readonly Candle[], detections: readonly Detection[], study: Study, tfMinutes: number, params: HpeParams = HPE_DEFAULTS,
): HpeProposal | null {
  const n = candles.length;
  const atr = atrSeries(candles, params.atrPeriod)[n - 1];
  if (!atr) return null;
  const P = candles[n - 1].c;
  const lookup = new Map(study.cells.map((c) => [cellKey(c.side, c.cls, c.bucket, c.hours), c]));
  let best: { d: Detection; level: number; cls: LevelClass; bucket: number; hours: number; p: number; cell: StudyCell; dist: number } | null = null;

  for (const d of detections) {
    const cls = classOf(d.kind);
    if (!cls) continue;
    const { level, idx } = levelOf(d);
    if (d.side === 'high' ? level <= P : level >= P) continue;
    if (tradedThrough(candles, d.side, level, idx, n - 1)) continue;
    const dist = Math.abs(level - P) / atr;
    if (dist < params.minTargetAtr) continue;
    const bucket = bucketOf(dist);
    for (const hours of HORIZON_HOURS) {
      const cell = lookup.get(cellKey(d.side, cls, bucket, hours));
      if (!cell || cell.n < params.minSamples) continue;
      const p = probability(study, cell, params.shrinkK);
      if (p < params.minProbability) continue;
      const cand = { d, level, cls, bucket, hours, p, cell, dist };
      if (!best || p > best.p || (p === best.p && (hours < best.hours || (hours === best.hours && dist < best.dist)))) best = cand;
      break; // shortest qualifying horizon for this level
    }
  }
  if (!best) return null;
  const bull = best.d.side === 'high';
  const mae = best.cell.maeQ80 !== null && best.cell.hit >= 10 ? Math.min(params.maxStopAtr, Math.max(params.minStopAtr, best.cell.maeQ80)) : params.fallbackStopAtr;
  return {
    direction: bull ? 'BULLISH' : 'BEARISH', entryPrice: P, target: best.level, stop: bull ? P - mae * atr : P + mae * atr, atr,
    createdT: candles[n - 1].t, expiryBars: Math.max(1, Math.round((best.hours * 60) / tfMinutes)),
    probability: best.p, samples: best.cell.n, horizonHours: best.hours, levelClass: best.cls, bucket: best.bucket, targetId: best.d.id,
  };
}

/** Snake path to the HPE target: eased legs that pause at up to two untaken same-side levels, small wave, clamped between stop and target. */
export function buildHpePath(
  p: { direction: string; target: number; stop: number; status: string; createdT: number; expiryBars: number; barsElapsed: number },
  candles: readonly Candle[], atr: number | null, detections: readonly Detection[] = [],
): { t: number; value: number }[] | null {
  const n = candles.length;
  if (!n || !atr) return null;
  const last = candles[n - 1];
  if (p.status !== 'VALID' && p.createdT !== last.t) return null;
  const interval = n > 1 ? last.t - candles[n - 2].t : 900;
  const remaining = p.status === 'VALID' ? Math.max(2, p.expiryBars - p.barsElapsed) : Math.max(2, p.expiryBars);
  const bull = p.direction === 'BULLISH';
  const sign = bull ? 1 : -1;
  const P0 = last.c;
  const mids = detections
    .filter((d) => classOf(d.kind) && d.side === (bull ? 'high' : 'low'))
    .map((d) => ({ ...levelOf(d), side: d.side }))
    .filter((l) => !tradedThrough(candles, l.side, l.level, l.idx, n - 1) && sign * (l.level - P0) > 0.15 * atr && sign * (p.target - l.level) > 0.15 * atr)
    .map((l) => l.level)
    .sort((x, y) => sign * x - sign * y)
    .filter((v, i, a) => i === 0 || Math.abs(v - a[i - 1]) > 0.15 * atr)
    .slice(0, 2);
  const way = [P0, ...mids, p.target];
  while (way.length > 2 && (way.length - 1) * 2 > remaining) way.splice(1, 1);
  const legs = way.slice(1).map((v, i) => Math.abs(v - way[i]));
  const total = legs.reduce((a, b) => a + b, 0) || 1;
  const H = Math.max(legs.length * 2, Math.min(remaining, Math.max(6, Math.ceil(total / (0.35 * atr)))));
  const bars = legs.map((l) => Math.max(2, Math.floor((H * l) / total)));
  bars[bars.length - 1] += H - bars.reduce((a, b) => a + b, 0);
  while (bars.reduce((a, b) => a + b, 0) > H) bars[bars.indexOf(Math.max(...bars))] -= 1;
  const span = Math.abs(P0 - p.stop), amp = Math.min(0.12 * atr, 0.2 * span), guard = 0.05 * span;
  const out = [{ t: last.t, value: P0 }];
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
