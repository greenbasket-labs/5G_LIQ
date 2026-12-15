import { describe, expect, it } from 'vitest';
import { runHunter } from './hunter';
import { runTraderMind } from './tradermind';
import type { Candle } from './types';
import { closedOnly, freezeSeries, normalize, seriesHash } from '../series';
import { parseDexPaprikaCandles, parseGeckoCandles, pickDexPaprikaPool, pickGeckoPool } from '../providers/parse';

const T0 = 1_700_000_000;
/** Flat 100-110 range with named dips (low, close). */
function series(n: number, dips: Record<number, number>): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const d = dips[i];
    return d === undefined
      ? { t: T0 + i * 900, o: 105, h: 110, l: 100, c: 105, v: 1 }
      : { t: T0 + i * 900, o: 105, h: 106, l: d, c: d < 95 && i >= 40 ? 101 : 102, v: 1 };
  });
}

describe('HUNTER', () => {
  it('flags matching lows as EQL and a distant low as a single L', () => {
    const r = runHunter(freezeSeries(series(45, { 10: 90, 20: 90.1, 30: 95 })));
    const lows = r.filter((d) => d.side === 'low');
    expect(lows.map((d) => d.kind).sort()).toEqual(['EQL', 'L']);
    const eql = lows.find((d) => d.kind === 'EQL')!;
    expect(eql.evidence.pivots.map((p) => p.idx)).toEqual([10, 20]);
    expect(eql.evidence.matches[0].tolerance).toBeCloseTo(Math.max(0.0035 * 90, 0.15 * eql.evidence.pivots[1].atr!), 9);
  });
  it('requires strict pivots (flat highs give no high pivots)', () => {
    expect(runHunter(freezeSeries(series(45, { 10: 90 }))).filter((d) => d.side === 'high')).toHaveLength(0);
  });
  it('does not confirm a pivot whose right-hand candles do not exist', () => {
    const r = runHunter(freezeSeries(series(45, { 43: 90 })));
    expect(r.some((d) => d.firstIdx === 43)).toBe(false);
  });
  it('mirrors for highs (EQH)', () => {
    const s = series(45, {}).map((c, i) => (i === 10 ? { ...c, h: 120 } : i === 22 ? { ...c, h: 120.2 } : c));
    expect(runHunter(freezeSeries(s)).some((d) => d.kind === 'EQH')).toBe(true);
  });
});

describe('TRADER-MIND', () => {
  it('builds a pool from two close lows and detects a wick-and-reclaim sweep', () => {
    const r = runTraderMind(freezeSeries(series(60, { 10: 90, 18: 90.2, 40: 88 })));
    const pool = r.find((d) => d.kind === 'POOL' && d.side === 'low')!;
    expect(pool.level).toBe(90);
    expect(pool.evidence.pivots.map((p) => p.idx)).toEqual([10, 18]);
    const sweeps = r.filter((d) => d.kind === 'SWEEP');
    expect(sweeps).toHaveLength(1);
    expect(sweeps[0].markerIdx).toBe(40);
  });
  it('does not group pivots more than 15 candles apart', () => {
    const r = runTraderMind(freezeSeries(series(60, { 10: 90, 30: 90.2 })));
    expect(r.filter((d) => d.kind === 'POOL')).toHaveLength(0);
  });
});

describe('Independence and shared series', () => {
  it('both engines read the same frozen series and never mutate it', async () => {
    const s = freezeSeries(series(60, { 10: 90, 18: 90.2, 40: 88 }));
    const before = await seriesHash(s);
    const h = runHunter(s); const t = runTraderMind(s);
    expect(await seriesHash(s)).toBe(before);
    expect(Object.isFrozen(s)).toBe(true);
    expect(h.every((d) => d.engine === 'HUNTER')).toBe(true);
    expect(t.every((d) => d.engine === 'TRADER_MIND')).toBe(true);
  });
  it('drops the still-forming candle', () => {
    const s = series(5, {});
    expect(closedOnly(s, 900, s[4].t + 100)).toHaveLength(4);
    expect(closedOnly(s, 900, s[4].t + 900)).toHaveLength(5);
  });
  it('normalizes ordering and duplicates', () => {
    const s = series(3, {});
    expect(normalize([s[2], s[0], s[0], s[1]]).map((c) => c.t)).toEqual(s.map((c) => c.t));
  });
});

describe('Provider parsing', () => {
  it('parses DexPaprika candles', () => {
    const c = parseDexPaprikaCandles([{ time_open: '2026-12-11T10:00:00Z', open: '1', high: '2', low: '0.5', close: '1.5', volume: 10 }]);
    expect(c[0]).toMatchObject({ t: Date.parse('2026-12-11T10:00:00Z') / 1000, h: 2, l: 0.5 });
  });
  it('parses GeckoTerminal candles', () => {
    const c = parseGeckoCandles({ data: { attributes: { ohlcv_list: [[1700000900, 1, 2, 0.5, 1.5, 9], [1700000000, 1, 2, 0.5, 1.4, 9]] } } });
    expect(normalize(c)[0].t).toBe(1700000000);
  });
  it('picks the most liquid pool', () => {
    expect(pickGeckoPool({ data: [{ attributes: { address: 'a', name: 'A', reserve_in_usd: '5' } }, { attributes: { address: 'b', name: 'B', reserve_in_usd: '50' } }] })?.address).toBe('b');
    expect(pickDexPaprikaPool({ results: [{ id: 'x', liquidity_usd: 1 }, { id: 'y', liquidity_usd: 9 }] })?.address).toBe('y');
  });
});
