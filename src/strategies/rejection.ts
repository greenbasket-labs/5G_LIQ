import type { Candle, Detection, Side } from '../engines/types';

export type RejectionStrategyId = 'WICK' | 'SWEEP_RECLAIM' | 'BODY' | 'TWO_CANDLE' | 'CONFLUENCE';
export interface RejectionSignal {
  id: string; strategy: RejectionStrategyId; strategyName: string; side: Side; level: number;
  lineIds: string[]; lineKinds: string[]; lineIndex: number; signalIndex: number; entry: number;
  stop: number; target1: number; target2: number; target3: number; risk: number; rewardRisk: number;
  note: string;
}
export const REJECTION_STRATEGIES: { id: RejectionStrategyId; name: string; color: string; description: string }[] = [
  { id: 'WICK', name: 'Wick Rejection', color: '#C06A16', description: 'Tests a confirmed liquidity line and closes back away from it with a directional candle body.' },
  { id: 'SWEEP_RECLAIM', name: 'Sweep-and-Reclaim', color: '#B3205A', description: 'Wicks through a confirmed line, then closes back on the original side.' },
  { id: 'BODY', name: 'Body Rejection', color: '#16836D', description: 'The candle body crosses the line and finishes decisively back on the approach side.' },
  { id: 'TWO_CANDLE', name: 'Two-Candle Rejection', color: '#7654B5', description: 'One closed candle tests the line; the following closed candle confirms rejection.' },
  { id: 'CONFLUENCE', name: 'Multi-Line Confluence', color: '#2876A8', description: 'A rejection occurs where at least two independently detected liquidity lines cluster.' },
];

function atrAt(candles: readonly Candle[], i: number, period = 14): number {
  const start = Math.max(1, i - period + 1); let sum = 0, n = 0;
  for (let j = start; j <= i; j++) { const p = candles[j - 1].c; sum += Math.max(candles[j].h - candles[j].l, Math.abs(candles[j].h - p), Math.abs(candles[j].l - p)); n++; }
  return n ? sum / n : Math.max(candles[i].h - candles[i].l, candles[i].c * 0.001);
}
function touched(c: Candle, level: number, tol: number): boolean { return c.l <= level + tol && c.h >= level - tol; }
function rejection(c: Candle, side: Side, level: number, tol: number): boolean {
  return side === 'low' ? touched(c, level, tol) && c.c > level + tol * 0.15 && c.c > c.o
    : touched(c, level, tol) && c.c < level - tol * 0.15 && c.c < c.o;
}
function sweep(c: Candle, side: Side, level: number): boolean {
  return side === 'low' ? c.l < level && c.c > level : c.h > level && c.c < level;
}
function makeSignal(strategy: RejectionStrategyId, d: Detection, lineIds: string[], lineKinds: string[], candles: readonly Candle[], i: number, note: string, level = d.level): RejectionSignal | null {
  const c = candles[i], a = atrAt(candles, i), risk = d.side === 'low' ? c.c - (c.l - a * 0.1) : (c.h + a * 0.1) - c.c;
  if (!(risk > 0) || !Number.isFinite(risk)) return null;
  const entry = c.c, stop = d.side === 'low' ? c.l - a * 0.1 : c.h + a * 0.1;
  const sign = d.side === 'low' ? 1 : -1;
  return { id: `${strategy}:${d.id}:${i}`, strategy, strategyName: REJECTION_STRATEGIES.find(x => x.id === strategy)!.name,
    side: d.side, level, lineIds, lineKinds, lineIndex: d.markerIdx, signalIndex: i, entry, stop,
    target1: entry + sign * risk, target2: entry + sign * risk * 2, target3: entry + sign * risk * 3,
    risk, rewardRisk: 1, note };
}

/** Research-only closed-candle rejection detectors. Existing engines and detections are read-only inputs. */
export function runRejectionStrategies(candles: readonly Candle[], detections: readonly Detection[]): RejectionSignal[] {
  if (candles.length < 3 || !detections.length) return [];
  const lines = detections.filter(d => d.kind !== 'SWEEP' && d.markerIdx >= 0 && d.markerIdx < candles.length);
  const out: RejectionSignal[] = [];
  for (const d of lines) {
    for (let i = Math.max(d.markerIdx + 1, 1); i < candles.length; i++) {
      const c = candles[i], tol = Math.max(atrAt(candles, i) * 0.08, d.level * 0.0005);
      if (rejection(c, d.side, d.level, tol)) {
        const s = makeSignal('WICK', d, [d.id], [d.kind], candles, i, 'Closed candle tested the line and closed away from it.'); if (s) out.push(s);
      }
      if (sweep(c, d.side, d.level)) {
        const s = makeSignal('SWEEP_RECLAIM', d, [d.id], [d.kind], candles, i, 'Closed candle swept beyond the line and reclaimed it.'); if (s) out.push(s);
      }
      const bodyCross = d.side === 'low' ? c.o <= d.level && c.c > d.level + tol : c.o >= d.level && c.c < d.level - tol;
      if (bodyCross) { const s = makeSignal('BODY', d, [d.id], [d.kind], candles, i, 'Candle body crossed the line and closed decisively back through it.'); if (s) out.push(s); }
      if (i > d.markerIdx + 1) {
        const prev = candles[i - 1];
        const confirms = d.side === 'low' ? c.c > d.level + tol && c.c > c.o : c.c < d.level - tol && c.c < c.o;
        if (touched(prev, d.level, tol) && confirms) {
          const s = makeSignal('TWO_CANDLE', d, [d.id], [d.kind], candles, i, 'Previous closed candle tested the line; this closed candle confirmed rejection.'); if (s) out.push(s);
        }
      }
      const nearby = lines.filter(x => x.id !== d.id && x.side === d.side && x.markerIdx < i && Math.abs(x.level - d.level) <= atrAt(candles, i) * 0.2);
      if (nearby.length && rejection(c, d.side, d.level, tol)) {
        const group = [d, ...nearby]; const avg = group.reduce((v, x) => v + x.level, 0) / group.length;
        const s = makeSignal('CONFLUENCE', d, group.map(x => x.id), group.map(x => x.kind), candles, i, `${group.length} same-side detected liquidity lines cluster within 0.2 ATR; candle rejected the cluster.`, avg); if (s) out.push(s);
      }
    }
  }
  const unique = new Map<string, RejectionSignal>();
  for (const s of out) unique.set(s.id, s);
  return [...unique.values()].sort((a, b) => a.signalIndex - b.signalIndex || a.strategy.localeCompare(b.strategy));
}
