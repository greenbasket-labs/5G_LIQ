// HPE history study: turns past candles + the engines' detections into look-ahead-safe samples, then into base-rate cells.
// This is the only HPE file that calls the engines (read-only: it runs them on historical series).
import { runHunter, type HunterParams } from '../engines/hunter';
import { runTraderMind, type TraderMindParams } from '../engines/tradermind';
import type { Candle, Detection, Side } from '../engines/types';
import { atrSeries, bucketOf, classOf, HORIZON_HOURS, levelOf, tradedThrough, type LevelClass, type StudyCell } from './hpe';

export interface SampleOutcome { side: Side; cls: LevelClass; bucket: number; obs: boolean[]; hit: boolean[]; mae: (number | null)[] }

/**
 * One sample per level STATE at the moment it became known (the candle where its last pivot was confirmed), using only information
 * available then. A later match upgrading a single into an equal level creates a new sample; it never rewrites the earlier one.
 * Outcome per horizon: did price reach the level within N hours, and how far did it move against that direction first (in ATR).
 */
export function samplesFromDetections(candles: readonly Candle[], detections: readonly Detection[], tfMinutes: number, atrPeriod = 14): SampleOutcome[] {
  const n = candles.length;
  const atrs = atrSeries(candles, atrPeriod);
  const out: SampleOutcome[] = [];

  const sampleAt = (d: Detection, upToPivot: number, s: number, cls: LevelClass) => {
    if (s >= n - 1) return;
    const atr = atrs[s];
    if (!atr) return;
    const { level, idx } = levelOf(d, upToPivot);
    const P = candles[s].c;
    if (d.side === 'high' ? level <= P : level >= P) return;
    if (tradedThrough(candles, d.side, level, idx, s)) return;
    const bucket = bucketOf(Math.abs(level - P) / atr);
    const obs: boolean[] = [], hit: boolean[] = [], mae: (number | null)[] = [];
    for (const h of HORIZON_HOURS) {
      const hc = Math.round((h * 60) / tfMinutes);
      if (s + hc > n - 1) { obs.push(false); hit.push(false); mae.push(null); continue; }
      let reached = -1, adverse = 0;
      for (let k = s + 1; k <= s + hc; k++) {
        adverse = Math.max(adverse, d.side === 'high' ? P - candles[k].l : candles[k].h - P);
        if (d.side === 'high' ? candles[k].h >= level : candles[k].l <= level) { reached = k; break; }
      }
      obs.push(true); hit.push(reached >= 0); mae.push(reached >= 0 ? Math.max(0, adverse) / atr : null);
    }
    out.push({ side: d.side, cls, bucket, obs, hit, mae });
  };

  for (const d of detections) {
    const cls = classOf(d.kind);
    if (!cls) continue;
    const right = d.evidence.params.right ?? 0;
    const ps = d.evidence.pivots;
    if (d.engine === 'HUNTER') ps.forEach((p, m) => sampleAt(d, m, p.idx + right, m === 0 ? 'SINGLE' : 'EQUAL'));
    else if (d.kind === 'POOL') ps.forEach((p, m) => { if (m >= 1) sampleAt(d, m, p.idx + right, 'POOL'); });
  }
  return out;
}

export interface Aggregator { cells: Map<string, { side: Side; cls: LevelClass; bucket: number; hours: number; n: number; hit: number; maes: number[] }>; samples: number }
export const newAggregator = (): Aggregator => ({ cells: new Map(), samples: 0 });

export function addSamples(agg: Aggregator, samples: readonly SampleOutcome[]) {
  for (const s of samples) {
    agg.samples++;
    HORIZON_HOURS.forEach((hours, i) => {
      if (!s.obs[i]) return;
      const key = `${s.side}|${s.cls}|${s.bucket}|${hours}`;
      let c = agg.cells.get(key);
      if (!c) agg.cells.set(key, (c = { side: s.side, cls: s.cls, bucket: s.bucket, hours, n: 0, hit: 0, maes: [] }));
      c.n++;
      if (s.hit[i]) { c.hit++; const m = s.mae[i]; if (m !== null) c.maes.push(m); }
    });
  }
}

export function finishAggregator(agg: Aggregator): StudyCell[] {
  return [...agg.cells.values()].map((c) => {
    const m = [...c.maes].sort((a, b) => a - b);
    return { side: c.side, cls: c.cls, bucket: c.bucket, hours: c.hours, n: c.n, hit: c.hit, maeQ80: m.length ? m[Math.floor(0.8 * (m.length - 1))] : null };
  });
}

/** Run the two engines on one historical series and return its samples. */
export function studySeries(candles: readonly Candle[], tfMinutes: number, hunter: HunterParams, tm: TraderMindParams): SampleOutcome[] {
  return samplesFromDetections(candles, [...runHunter(candles, hunter), ...runTraderMind(candles, tm)], tfMinutes);
}
