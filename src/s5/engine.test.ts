import { describe, expect, it } from 'vitest';
import { detectAll, prepare, TF_SEC, type S5Candle } from './engine';
function candles(n=120):S5Candle[]{const a:S5Candle[]=[];for(let i=0;i<n;i++){const close=100+Math.sin(i/4)*2+Math.sin(i/13);a.push({time:1700000100+i*900,open:close-.2,high:close+.8,low:close-.8,close,volume:1000});}return a.map(c=>({...c,time:Math.floor(c.time/900)*900}));}
describe('S5 historical research module',()=>{
 it('uses 15m/1h/4h timeframe seconds',()=>{expect(TF_SEC['15m']).toBe(900);expect(TF_SEC['1h']).toBe(3600);expect(TF_SEC['4h']).toBe(14400);});
 it('splits gaps and keeps only segments of at least 40 candles',()=>{const c=candles();const broken=[...c.slice(0,50),...c.slice(55)];const segments=prepare(broken,'15m',Infinity);expect(segments.length).toBe(2);expect(segments.every(s=>s.length>=40)).toBe(true);});
 it('returns separate low/high S5 event collections without changing candle input',()=>{const c=candles();const before=JSON.stringify(c);const result=detectAll(c,900);expect(Array.isArray(result.events)).toBe(true);expect(Array.isArray(result.untouched)).toBe(true);expect(JSON.stringify(c)).toBe(before);});
});
