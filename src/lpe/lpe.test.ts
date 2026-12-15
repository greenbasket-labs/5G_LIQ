import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Candle, Detection } from '../engines/types';
import { accuracy, buildPath, buildProjection, evaluate, LPE_DEFAULTS, lpeLastAtr, type Prediction } from './lpe';

const T0 = 1_700_000_000;
const flat = (n: number): Candle[] => Array.from({ length: n }, (_, i) => ({ t: T0 + i * 900, o: 105, h: 110, l: 100, c: 105, v: 1 }));
const det = (p: Partial<Detection> & Pick<Detection, 'id' | 'engine' | 'side' | 'kind' | 'level'>): Detection => ({
  firstIdx: 5, lastIdx: 5, markerIdx: 5, evidence: { rule: '', pivots: [], matches: [], params: {}, candles: [] }, ...p,
});

describe('LPE projection', () => {
  it('goes bullish after a low-side sweep and targets untaken high-side liquidity', () => {
    const c = flat(40); c[36] = { ...c[36], l: 88, c: 101 };
    const r = buildProjection(c, [
      det({ id: 'sw', engine: 'TRADER_MIND', side: 'low', kind: 'SWEEP', level: 90, markerIdx: 36, lastIdx: 30 }),
      det({ id: 'eqh', engine: 'HUNTER', side: 'high', kind: 'EQH', level: 120, lastIdx: 20 }),
    ])!;
    expect(r.direction).toBe('BULLISH');
    expect(r.basis.mode).toBe('SWEEP');
    expect(r.target).toBe(120);
    expect(r.stop).toBeCloseTo(88 - LPE_DEFAULTS.stopBuffer * r.atr, 9);
  });
  it('goes bearish after a high-side sweep', () => {
    const c = flat(40); c[37] = { ...c[37], h: 123, c: 108 };
    const r = buildProjection(c, [
      det({ id: 'sw', engine: 'HUNTER', side: 'high', kind: 'SWEEP', level: 118, markerIdx: 37 }),
      det({ id: 'pool', engine: 'TRADER_MIND', side: 'low', kind: 'POOL', level: 92, lastIdx: 20 }),
    ])!;
    expect(r.direction).toBe('BEARISH');
    expect(r.target).toBe(92);
    expect(r.stop).toBeGreaterThan(123);
  });
  it('without a sweep, is drawn to the best-scoring level and uses the nearest opposite level as stop', () => {
    const r = buildProjection(flat(40), [
      det({ id: 'up', engine: 'HUNTER', side: 'high', kind: 'EQH', level: 112, lastIdx: 20 }),
      det({ id: 'dn', engine: 'TRADER_MIND', side: 'low', kind: 'POOL', level: 95, lastIdx: 20 }),
    ])!;
    expect(r.direction).toBe('BULLISH');
    expect(r.basis).toMatchObject({ mode: 'DRAW', targetId: 'up', stopId: 'dn' });
    expect(r.stop).toBeCloseTo(95 - LPE_DEFAULTS.stopBuffer * r.atr, 9);
  });
  it('ignores liquidity that price has already traded through', () => {
    const c = flat(40); c[25] = { ...c[25], h: 125 };
    expect(buildProjection(c, [det({ id: 'old', engine: 'HUNTER', side: 'high', kind: 'EQH', level: 120, lastIdx: 10 })])).toBeNull();
  });
  it('returns null when there is no setup or the target is too close', () => {
    expect(buildProjection(flat(40), [])).toBeNull();
    expect(buildProjection(flat(40), [det({ id: 'near', engine: 'HUNTER', side: 'high', kind: 'H', level: 106 })])).toBeNull();
  });
  it('reads inputs without mutating them and imports no engine code', () => {
    const c = Object.freeze(flat(40).map((x) => Object.freeze(x)));
    const d = Object.freeze([Object.freeze(det({ id: 'up', engine: 'HUNTER', side: 'high', kind: 'EQH', level: 120 }))]);
    expect(() => buildProjection(c, d)).not.toThrow();
    const src = readFileSync(new URL('./lpe.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/from '\.\.\/engines\/(hunter|tradermind)'/);
  });
});

const pred = (o: Partial<Prediction> = {}) => ({ direction: 'BULLISH' as const, target: 120, stop: 95, createdT: T0, expiryBars: 5, ...o });
const after = (rows: Partial<Candle>[]): Candle[] => [{ t: T0, o: 105, h: 110, l: 100, c: 105, v: 1 }, ...rows.map((r, i) => ({ t: T0 + (i + 1) * 900, o: 105, h: 110, l: 100, c: 105, v: 1, ...r }))];

describe('LPE outcome evaluation', () => {
  it('VALID while neither level is touched', () => expect(evaluate(pred(), after([{}, {}])).status).toBe('VALID'));
  it('TARGET REACHED', () => expect(evaluate(pred(), after([{}, { h: 121 }])).status).toBe('TARGET REACHED'));
  it('INVALIDATED', () => expect(evaluate(pred(), after([{ l: 94 }])).status).toBe('INVALIDATED'));
  it('same-candle stop and target counts as INVALIDATED', () => expect(evaluate(pred(), after([{ l: 94, h: 121 }])).status).toBe('INVALIDATED'));
  it('EXPIRED after expiryBars candles', () => expect(evaluate(pred(), after([{}, {}, {}, {}, {}])).status).toBe('EXPIRED'));
  it('ignores touches after expiry', () => expect(evaluate(pred(), after([{}, {}, {}, {}, {}, { h: 130 }])).status).toBe('EXPIRED'));
  it('bearish mirrors', () => {
    const p = pred({ direction: 'BEARISH', target: 90, stop: 115 });
    expect(evaluate(p, after([{ l: 89 }])).status).toBe('TARGET REACHED');
    expect(evaluate(p, after([{ h: 116 }])).status).toBe('INVALIDATED');
  });
});

describe('LPE liquidity route', () => {
  const mk = (o: Partial<Prediction>) => ({ ...pred({ createdT: T0 + 39 * 900, target: 140, stop: 90 }), status: 'VALID', barsElapsed: 0, ...o }) as Prediction;
  const dets = [
    det({ id: 'grab', engine: 'HUNTER', side: 'low', kind: 'EQL', level: 99.9, lastIdx: 20 }),
    det({ id: 'mid', engine: 'TRADER_MIND', side: 'high', kind: 'POOL', level: 120, lastIdx: 20 }),
  ];
  it('sweeps the NEAREST low (goes through it), then rallies via a mid level to the target', () => {
    const c = flat(40);
    const path = buildPath(mk({ expiryBars: 40 }), c, 10, dets)!;
    const vals = path.map((q) => q.value);
    const iMin = vals.indexOf(Math.min(...vals));
    const iMid = vals.findIndex((v) => Math.abs(v - 120) < 1e-6);
    expect(vals[0]).toBe(105);
    expect(Math.min(...vals)).toBeCloseTo(99.9 - 0.15 * 10, 6); // pushed through the level by sweepDepth
    expect(Math.min(...vals)).toBeLessThan(99.9);
    expect(iMid).toBeGreaterThan(iMin);
    expect(vals[vals.length - 1]).toBeCloseTo(140, 9);
    expect(vals.every((v) => v > 90 && v <= 140)).toBe(true);
    expect(path.every((q, i) => i === 0 || q.t > path[i - 1].t)).toBe(true);
  });
  it('picks the nearest low, not a deeper one, and rallies after the sweep', () => {
    const d = [...dets, det({ id: 'deep', engine: 'HUNTER', side: 'low', kind: 'EQL', level: 94, lastIdx: 20 })];
    const vals = buildPath(mk({ expiryBars: 40 }), flat(40), 10, d)!.map((q) => q.value);
    const iMin = vals.indexOf(Math.min(...vals));
    expect(Math.min(...vals)).toBeCloseTo(98.4, 6);
    expect(vals[vals.length - 1]).toBeGreaterThan(vals[iMin] + 30);
    expect(iMin).toBeLessThan(vals.length / 2);
  });
  it('does not dip again when the prediction already follows a real sweep', () => {
    const vals = buildPath(mk({ expiryBars: 40, basis: { mode: 'SWEEP', targetId: 't', stopId: null, sweepId: 's' } }), flat(40), 10, dets)!.map((q) => q.value);
    expect(Math.min(...vals)).toBeGreaterThan(103);
  });
  it('mirrors for bearish routes', () => {
    const c = flat(40);
    const d = [det({ id: 'g', engine: 'HUNTER', side: 'high', kind: 'EQH', level: 110.1, lastIdx: 20 }), det({ id: 'm', engine: 'TRADER_MIND', side: 'low', kind: 'POOL', level: 90, lastIdx: 20 })];
    const vals = buildPath(mk({ direction: 'BEARISH', target: 70, stop: 120, expiryBars: 40 }), c, 10, d)!.map((q) => q.value);
    expect(Math.max(...vals)).toBeCloseTo(110.1 + 1.5, 6);
    expect(vals.some((v) => Math.abs(v - 90) < 1e-6)).toBe(true);
    expect(vals[vals.length - 1]).toBeCloseTo(70, 9);
    expect(vals.every((v) => v < 120 && v >= 70)).toBe(true);
  });
  it('ignores liquidity already taken and drops pause points when little time remains', () => {
    const c = flat(40); c[30] = { ...c[30], h: 125 };
    const taken = buildPath(mk({ expiryBars: 40 }), c, 10, dets)!.map((q) => q.value);
    expect(taken.some((v) => Math.abs(v - 120) < 1e-6)).toBe(false);
    expect(buildPath(mk({ expiryBars: 24, barsElapsed: 22 }), flat(40), 10, dets)).toHaveLength(3);
  });
});

describe('LPE path and accuracy', () => {
  it('starts at the latest close, ends at the target, stays on the right side of the stop', () => {
    const c = flat(40);
    const p = { ...pred({ createdT: c[39].t, target: 120, stop: 95 }), status: 'VALID', barsElapsed: 0 } as Prediction;
    const path = buildPath(p, c, lpeLastAtr(c, 14))!;
    expect(path[0]).toEqual({ t: c[39].t, value: 105 });
    expect(path[path.length - 1].value).toBeCloseTo(120, 9);
    expect(path.every((x) => Number.isFinite(x.value) && x.value > 95)).toBe(true);
    expect(buildPath({ ...p, status: 'EXPIRED', createdT: c[10].t }, c, 5)).toBeNull();
  });
  it('counts every outcome, including failures', () => {
    const a = accuracy([{ status: 'TARGET REACHED' }, { status: 'INVALIDATED' }, { status: 'EXPIRED' }, { status: 'VALID' }]);
    expect(a).toMatchObject({ total: 4, open: 1, target: 1, invalidated: 1, expired: 1 });
    expect(a.hitRate).toBeCloseTo(1 / 3, 9);
    expect(accuracy([]).hitRate).toBeNull();
  });
});
