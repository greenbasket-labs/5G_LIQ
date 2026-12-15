export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }
export type EngineId = 'HUNTER' | 'TRADER_MIND';
export type Side = 'high' | 'low';
export type Kind = 'H' | 'L' | 'EQH' | 'EQL' | 'POOL' | 'SWEEP';

export interface PivotEvidence { idx: number; t: number; price: number; atr: number | null }
export interface MatchEvidence {
  idx: number; comparedToIdx: number; diff: number; tolerance: number;
  pctTerm: number | null; atrTerm: number; maxGap: number | null;
}
export interface EvidenceCandle { idx: number; t: number; o: number; h: number; l: number; c: number }
export interface Evidence {
  rule: string;
  pivots: PivotEvidence[];
  matches: MatchEvidence[];
  params: Record<string, number>;
  candles: EvidenceCandle[];
  note?: string;
}
export interface Detection {
  id: string; engine: EngineId; side: Side; kind: Kind; level: number;
  firstIdx: number; lastIdx: number; markerIdx: number; evidence: Evidence;
}
