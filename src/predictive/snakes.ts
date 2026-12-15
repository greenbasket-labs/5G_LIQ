import type { Candle } from '../engines/types';

export type ForecastEngineId = 'SNAKE_TREND' | 'SNAKE_LIQUIDITY' | 'SNAKE_MOMENTUM';
export type ForecastSide = 'LONG' | 'SHORT';
export interface ForecastPoint { t: number; value: number }
export interface ForecastPath {
  id: string; engine: ForecastEngineId; label: 'MAIN' | 'ALTERNATIVE'; side: ForecastSide;
  points: ForecastPoint[]; entry: number; stop: number; target1: number; target2: number; target3: number;
  confidence: number; rationale: string; invalidation: number; risk: number;
}
export interface ForecastBundle { engine: ForecastEngineId; name: string; color: string; main: ForecastPath; alternative: ForecastPath }
export const FORECAST_META: Record<ForecastEngineId, {name:string;color:string}> = {
  SNAKE_TREND: { name: 'Snake Trend Predictor', color: '#2563EB' },
  SNAKE_LIQUIDITY: { name: 'Liquidity Reversal Predictor', color: '#9333EA' },
  SNAKE_MOMENTUM: { name: 'Momentum Breakout Predictor', color: '#0F9D8A' },
};

function atr(c: readonly Candle[], period = 14): number {
  const start = Math.max(1, c.length - period);
  const tr: number[] = [];
  for (let i = start; i < c.length; i++) tr.push(Math.max(c[i].h-c[i].l,Math.abs(c[i].h-c[i-1].c),Math.abs(c[i].l-c[i-1].c)));
  const value = tr.length ? tr.reduce((a,b)=>a+b,0)/tr.length : c[c.length-1].h-c[c.length-1].l;
  return Math.max(value, c[c.length-1].c * 0.0001);
}
function clamp(n:number,lo:number,hi:number){return Math.max(lo,Math.min(hi,n));}
function regressionSlope(values:number[]):number {
  const n=values.length, meanX=(n-1)/2, meanY=values.reduce((a,b)=>a+b,0)/n;
  let num=0,den=0; for(let i=0;i<n;i++){num+=(i-meanX)*(values[i]-meanY);den+=(i-meanX)**2;}
  return den ? num/den : 0;
}
function makePath(engine:ForecastEngineId,label:'MAIN'|'ALTERNATIVE',side:ForecastSide,c:readonly Candle[],step:number,amp:number,confidence:number,rationale:string,a:number):ForecastPath {
  const last=c[c.length-1], entry=last.c, dir=side==='LONG'?1:-1;
  const recent=c.slice(-12);
  const swingLow=Math.min(...recent.map(x=>x.l)), swingHigh=Math.max(...recent.map(x=>x.h));
  const stop=side==='LONG'?Math.min(swingLow,entry-a*0.8):Math.max(swingHigh,entry+a*0.8);
  const risk=Math.max(Math.abs(entry-stop),a*0.65);
  const target1=entry+dir*risk, target2=entry+dir*risk*2, target3=entry+dir*risk*3;
  const points:ForecastPoint[]=[{t:last.t,value:entry}];
  // A deliberately legible three-swing projected "snake", not a straight-line extrapolation.
  const sign=dir;
  const levels=[entry+sign*amp*0.55,entry-sign*amp*0.18,entry+sign*amp*1.05,entry+sign*amp*0.62,entry+sign*amp*1.55];
  levels.forEach((value,i)=>points.push({t:last.t+step*(i+1),value}));
  return {id:`${engine}:${label}:${last.t}`,engine,label,side,points,entry,stop,target1,target2,target3,confidence,rationale,invalidation:stop,risk};
}
function pair(engine:ForecastEngineId,c:readonly Candle[],step:number,mainSide:ForecastSide,score:number,why:string,a:number):ForecastBundle {
  const main=makePath(engine,'MAIN',mainSide,c,step,a*2.6,score,why,a);
  const altSide=mainSide==='LONG'?'SHORT':'LONG';
  const alternative=makePath(engine,'ALTERNATIVE',altSide,c,step,a*1.9,100-score,'Alternative scenario: price rejects the main path and moves in the opposite direction.',a);
  return {...FORECAST_META[engine],engine,main,alternative};
}

/** Research forecasts use only the supplied closed candles. Scores are heuristic, not calibrated probabilities. */
export function runPredictiveSnakes(c:readonly Candle[],stepSeconds:number):ForecastBundle[] {
  if(c.length<12 || !Number.isFinite(stepSeconds) || stepSeconds<=0) return [];
  const a=atr(c), closes=c.map(x=>x.c), last=c[c.length-1];
  const trendWindow=closes.slice(-12), slope=regressionSlope(trendWindow);
  const trendNorm=clamp(slope*11/a,-1,1);
  const trendSide:ForecastSide=trendNorm>=0?'LONG':'SHORT';
  const trendScore=Math.round(clamp(54+Math.abs(trendNorm)*32,54,86));
  const trendWhy=`12-candle regression ${trendNorm>=0?'rising':'falling'}; slope ${slope.toPrecision(4)} per candle, ATR ${a.toPrecision(4)}.`;

  const range=c.slice(-20), hi=Math.max(...range.map(x=>x.h)), lo=Math.min(...range.map(x=>x.l));
  const nearLow=(last.c-lo)/(hi-lo||a), nearHigh=(hi-last.c)/(hi-lo||a);
  const prior=c.slice(-9,-1);
  const recentLow=Math.min(...prior.map(x=>x.l)), recentHigh=Math.max(...prior.map(x=>x.h));
  const bullishSweep=last.l<recentLow && last.c>recentLow;
  const bearishSweep=last.h>recentHigh && last.c<recentHigh;
  const liqSide:ForecastSide=bullishSweep?'LONG':bearishSweep?'SHORT':nearLow<nearHigh?'LONG':'SHORT';
  const liqScore=Math.round(clamp(52+(bullishSweep||bearishSweep?24:0)+Math.abs(nearLow-nearHigh)*18,52,88));
  const liqWhy=bullishSweep?'Latest closed candle swept a recent low and reclaimed it.':bearishSweep?'Latest closed candle swept a recent high and reclaimed it.':`Price location within the recent 20-candle range favours a reaction from the ${liqSide==='LONG'?'lower':'upper'} side; no fresh sweep confirmed.`;

  const body=c.slice(-5).map(x=>x.c-x.o), momentum=body.reduce((s,x)=>s+x,0)/5;
  const compression=(Math.max(...c.slice(-6).map(x=>x.h))-Math.min(...c.slice(-6).map(x=>x.l)))/a;
  const momentumNorm=clamp(momentum*5/a,-1,1);
  const momentumSide:ForecastSide=momentumNorm>=0?'LONG':'SHORT';
  const momentumScore=Math.round(clamp(50+Math.abs(momentumNorm)*27+(compression<2.2?8:0),50,84));
  const momentumWhy=`Five-candle average body ${momentum.toPrecision(4)}; recent six-candle range ${compression.toFixed(2)} ATR${compression<2.2?' (compressed)':''}.`;

  return [
    pair('SNAKE_TREND',c,stepSeconds,trendSide,trendScore,trendWhy,a),
    pair('SNAKE_LIQUIDITY',c,stepSeconds,liqSide,liqScore,liqWhy,a),
    pair('SNAKE_MOMENTUM',c,stepSeconds,momentumSide,momentumScore,momentumWhy,a),
  ];
}
