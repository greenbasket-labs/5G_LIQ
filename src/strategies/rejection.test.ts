import { describe, expect, it } from 'vitest';
import { runRejectionStrategies } from './rejection';
import type { Candle, Detection } from '../engines/types';

const candles: Candle[] = Array.from({ length: 20 }, (_, i) => ({
  t: 1000 + i * 900, o: 10, h: 10.2, l: 9.8, c: 10, v: 1
}));

candles[10] = { t: 10000, o: 10.1, h: 10.2, l: 9.7, c: 10.15, v: 1 };

const det: Detection = {
  id: 'L1', engine: 'HUNTER', side: 'low', kind: 'EQL',
  level: 9.9, firstIdx: 4, lastIdx: 8, markerIdx: 9,
  evidence: { rule: 'test', pivots: [], matches: [], params: {}, candles: [] }
};

describe('rejection strategy lab', () => {
  it('detects a closed-candle wick rejection after a confirmed line', () => {
    const found = runRejectionStrategies(candles, [det]);
    expect(found.some(s => s.strategy === 'WICK' && s.signalIndex === 10)).toBe(true);
  });

  it('uses a common transparent 1R/2R/3R target ladder', () => {
    const s = runRejectionStrategies(candles, [det]).find(x => x.strategy === 'WICK')!;
    expect(s.target1 - s.entry).toBeCloseTo(s.risk);
    expect(s.target2 - s.entry).toBeCloseTo(s.risk * 2);
    expect(s.target3 - s.entry).toBeCloseTo(s.risk * 3);
  });

  it('does not create a signal on or before the line confirmation candle', () => {
    const confirmationCandleDetection = { ...det, markerIdx: 10 };
    expect(runRejectionStrategies(candles.slice(0, 11), [confirmationCandleDetection])).toHaveLength(0);
  });
});
