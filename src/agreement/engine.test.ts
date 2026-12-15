import { describe, expect, it } from 'vitest';
import { buildAgreement } from './engine';
import type { Candle } from '../engines/types';
const candles=(n:number):Candle[]=>Array.from({length:n},(_,i)=>({t:900*(i+1),o:100+i,h:102+i,l:99+i,c:101+i,v:10}));
describe('Aligned Agreement Prediction Engine',()=>{
 it('requires 12 closed candles, not 20 or 24',()=>{const r=buildAgreement(candles(11),'15M',[],[],[]);expect(r.status).toBe('INSUFFICIENT_CANDLE_HISTORY');const ready=buildAgreement(candles(12),'15M',[],[],[]);expect(ready.status).toBe('READY');expect(ready.path.length).toBeGreaterThan(1)});
 it('keeps missing contributors missing and redistributes available weight',()=>{const r=buildAgreement(candles(12),'1H',[],[],[]);expect(r.contributors.every(x=>x.status==='MISSING'||x.status==='AVAILABLE')).toBe(true);expect(r.contributors.filter(x=>x.status==='AVAILABLE').length).toBe(1);expect(r.contributors.find(x=>x.id==='PRICE_STRUCTURE')?.effectiveWeight).toBe(100)});
 it('draws one continuous snake when only one indicator is available',()=>{const d:any={id:'h1',engine:'HUNTER',side:'low',kind:'L',level:90,firstIdx:2,lastIdx:2,markerIdx:2,evidence:{pivots:[],matches:[],params:{},candles:[],rule:'test'}};const r=buildAgreement(candles(12),'15M',[d],[],[]);expect(r.direction).toBe('BULLISH');expect(r.path.length).toBeGreaterThan(1);expect(r.available).toBeGreaterThan(0)});
});
