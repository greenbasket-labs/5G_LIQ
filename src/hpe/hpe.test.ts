import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HUNTER_DEFAULTS } from '../engines/hunter';
import { TRADER_MIND_DEFAULTS } from '../engines/tradermind';
import type { Candle, Detection } from '../engines/types';
import { buildHpeProjection, buildHpePath, cellKey, HPE_DEFAULTS, pooledRate, probability, type Study, type StudyCell } from './hpe';
import { addSamples, finishAggregator, newAggregator, samplesFromDetections, studySeries } from './study';

const T0 = 1_700_000_000;
const flat = (n: number): Candle[] => Array.from({ length: n }, (_, i) => ({ t: T0 + i * 3600, o: 105, h: 110, l: 100, c: 105, v: 1 }));
const eql = (): Detection => ({
  id: 'H-EQL', engine: 'HUNTER', side: 'low', kind: 'EQL', level: 90, firstIdx: 20, lastIdx: 30, markerIdx: 30,
  evidence: { rule: '', matches: [], candles: [], params: { right: 2 }, pivots: [{ idx: 20, t: 0, price: 90, atr: 10 }, { idx: 30, t: 0, price: 90.1, atr: 10 }] },
});

describe('HPE samples (look-ahead safe)', () => {
  it('creates a SINGLE sample when the first pivot is confirmed and an EQUAL sample when the match is confirmed', () => {
    const s = samplesFromDetections(flat(60), [eql()], 60);
    expect(s.map((x) => x.cls)).toEqual(['SINGLE', 'EQUAL']);
  });
  it('measures reach per horizon and adverse move before reaching', () => {
    const c = flat(60); c[36] = { ...c[36], l: 89 }; // EQUAL sample known at 32; reached 4 candles later
    const e = samplesFromDetections(c, [eql()], 60).find((x) => x.cls === 'EQUAL')!;
    expect(e.hit).toEqual([false, true, true, true]); // not within 3h, within 6h/12h/24h
    expect(e.mae[1]).toBeCloseTo(0.5, 6); // price first rose 5 = 0.5 ATR against the downward target
    expect(e.bucket).toBe(2); // 15 away / 10 ATR = 1.5 ATR
  });
  it('excludes samples without a fully observed horizon and levels already traded through', () => {
    const near = samplesFromDetections(flat(45), [eql()], 60).find((x) => x.cls === 'EQUAL')!; // known at 32: only 12 candles left
    expect(near.obs).toEqual([true, true, true, false]);
    const c = flat(60); c[21] = { ...c[21], l: 80 }; // level broken before either sample is known
    expect(samplesFromDetections(c, [eql()], 60)).toHaveLength(0);
  });
});

describe('HPE aggregation and projection', () => {
  it('aggregates cells with an 80th percentile adverse move', () => {
    const agg = newAggregator();
    const mk = (m: number) => ({ side: 'high' as const, cls: 'SINGLE' as const, bucket: 2, obs: [true, true, true, true], hit: [true, true, true, true], mae: [m, m, m, m] });
    addSamples(agg, [0, 1, 2, 3, 4].map(mk));
    const c = finishAggregator(agg).find((x) => x.hours === 3)!;
    expect(c).toMatchObject({ n: 5, hit: 5, maeQ80: 3 });
  });

  const cell = (o: Partial<StudyCell>): StudyCell => ({ side: 'high', cls: 'EQUAL', bucket: 2, hours: 6, n: 100, hit: 80, maeQ80: 0.8, ...o });
  const study = (cells: StudyCell[]): Study => ({ createdAt: '', provider: 'x', timeframe: '1H', tokensRequested: 100, tokensOk: 100, tokensFailed: 0, samples: 1000, cells });
  const up = (level: number, kind: Detection['kind'] = 'EQH', id = 'u'): Detection => ({ ...eql(), id, side: 'high', kind, level, lastIdx: 20, firstIdx: 10, markerIdx: 20, evidence: { ...eql().evidence, pivots: [{ idx: 10, t: 0, price: level, atr: null }] } });

  it('predicts the level whose historical cell is strongest, with horizon-based expiry and an evidence-based stop', () => {
    const c = flat(40); // price 105, ATR 10
    const r = buildHpeProjection(c, [up(120)], study([cell({})]), 60)!; // 15 away = 1.5 ATR -> bucket 2
    expect(r).toMatchObject({ direction: 'BULLISH', target: 120, horizonHours: 6, expiryBars: 6, targetId: 'u', samples: 100 });
    expect(r.stop).toBeCloseTo(105 - 0.8 * r.atr, 9); // clamped to >= 0.5 ATR: 0.8 ATR
    expect(r.probability).toBeCloseTo((80 + 20 * 0.8) / 120, 9);
  });
  it('uses the shortest qualifying horizon and respects 15M timeframes', () => {
    const c = flat(40);
    const r = buildHpeProjection(c, [up(120)], study([cell({ hours: 12 }), cell({ hours: 3, hit: 70 })]), 15)!;
    expect(r.horizonHours).toBe(3); expect(r.expiryBars).toBe(12);
  });
  it('returns nothing when history is thin, weak, or the level is too near or already taken', () => {
    const c = flat(40);
    expect(buildHpeProjection(c, [up(120)], study([cell({ n: 10, hit: 10 })]), 60)).toBeNull();
    expect(buildHpeProjection(c, [up(120)], study([cell({ hit: 40 })]), 60)).toBeNull();
    expect(buildHpeProjection(c, [up(107)], study([cell({ bucket: 0 })]), 60)).toBeNull();
    const t = flat(40); t[30] = { ...t[30], h: 125 };
    expect(buildHpeProjection(t, [up(120)], study([cell({})]), 60)).toBeNull();
  });
  it('shrinks thin cells toward the pooled rate', () => {
    const s = study([cell({ n: 100, hit: 50, hours: 6 }), cell({ bucket: 1, n: 2, hit: 2, hours: 6 })]);
    expect(pooledRate(s, 6)).toMatchObject({ n: 102, hit: 52 });
    expect(probability(s, s.cells[1], 20)).toBeLessThan(0.6);
  });
  it('builds a path that ends at the target and stays between stop and target', () => {
    const c = flat(40);
    const pred = { direction: 'BULLISH', target: 125, stop: 98, status: 'VALID', createdT: c[39].t, expiryBars: 12, barsElapsed: 0 };
    const path = buildHpePath(pred, c, 10, [up(115)])!;
    expect(path[0].value).toBe(105);
    expect(path[path.length - 1].value).toBeCloseTo(125, 9);
    expect(path.some((q) => Math.abs(q.value - 115) < 1e-6)).toBe(true);
    expect(path.every((q) => q.value >= 98 && q.value <= 125)).toBe(true);
  });
  it('hpe.ts imports no engine code and cellKey is stable', () => {
    expect(readFileSync(new URL('./hpe.ts', import.meta.url), 'utf8')).not.toMatch(/engines\/(hunter|tradermind)'/);
    expect(cellKey('low', 'POOL', 3, 12)).toBe('low|POOL|3|12');
    expect(HPE_DEFAULTS.minSamples).toBe(30);
  });
});

function rng(seed: number) { let a = seed; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function walk(seed: number, n = 300): Candle[] {
  const r = rng(seed); let p = 0.001 * (1 + r()); const out: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const o = p, c = o * (1 + (r() - 0.5) * 0.04), h = Math.max(o, c) * (1 + r() * 0.015), l = Math.min(o, c) * (1 - r() * 0.015);
    out.push({ t: T0 + i * 3600, o, h, l, c, v: 1 }); p = c;
  }
  return out;
}

describe('HPE study pipeline on 120 simulated tokens (plumbing check, not an edge claim)', () => {
  it('produces consistent cells and nearer levels are reached more often', () => {
    const agg = newAggregator();
    for (let s = 1; s <= 120; s++) addSamples(agg, studySeries(walk(s), 60, HUNTER_DEFAULTS, TRADER_MIND_DEFAULTS));
    const cells = finishAggregator(agg);
    expect(agg.samples).toBeGreaterThan(500);
    expect(cells.every((c) => c.n >= c.hit && c.hit >= 0 && (c.maeQ80 === null || Number.isFinite(c.maeQ80)))).toBe(true);
    const rate = (bucket: number) => { const cs = cells.filter((c) => c.hours === 12 && c.bucket === bucket); const n = cs.reduce((a, c) => a + c.n, 0); return { n, r: cs.reduce((a, c) => a + c.hit, 0) / (n || 1) }; };
    const near = rate(1), far = rate(4);
    if (near.n > 50 && far.n > 50) expect(near.r).toBeGreaterThan(far.r);
  });
});
