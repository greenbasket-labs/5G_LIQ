import { describe, expect, it } from 'vitest';
import { runPredictiveSnakes } from './snakes';
import type { Candle } from '../engines/types';

function candles(n=40): Candle[] {
  return Array.from({length:n},(_,i)=>{
    const c=100+i*0.35+Math.sin(i/2)*0.7;
    return {t:1_700_000_000+i*900,o:c-0.15,h:c+0.45,l:c-0.5,c,v:1000+i};
  });
}
describe('predictive snake research engines',()=>{
  it('returns three independent forecasts with main and alternative paths',()=>{
    const result=runPredictiveSnakes(candles(),900);
    expect(result).toHaveLength(3);
    for(const b of result){
      expect(b.main.label).toBe('MAIN');
      expect(b.alternative.label).toBe('ALTERNATIVE');
      expect(b.main.points.length).toBeGreaterThan(2);
      expect(b.alternative.points.length).toBeGreaterThan(2);
      expect(b.main.points[0].t).toBe(candles()[candles().length-1].t);
      expect(b.main.points[b.main.points.length-1].t).toBeGreaterThan(candles()[candles().length-1].t);
      expect(b.main.confidence).toBeGreaterThanOrEqual(0);
      expect(b.main.confidence).toBeLessThanOrEqual(100);
      expect(b.main.target1).not.toBe(b.main.entry);
      expect(b.main.stop).not.toBe(b.main.entry);
    }
  });
  it('does not forecast with fewer than 12 closed candles',()=>{
    expect(runPredictiveSnakes(candles(11),900)).toHaveLength(0);
  });
  it('rejects an invalid timeframe interval',()=>{
    expect(runPredictiveSnakes(candles(),0)).toHaveLength(0);
  });
});
