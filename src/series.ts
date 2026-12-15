import type { Candle } from './engines/types';

export type Timeframe = '15M' | '1H';
export const TF_SECONDS: Record<Timeframe, number> = { '15M': 900, '1H': 3600 };

/** Sort ascending, drop duplicates and invalid rows. */
export function normalize(rows: Candle[]): Candle[] {
  const good = rows.filter((r) => [r.t, r.o, r.h, r.l, r.c].every(Number.isFinite) && r.h >= r.l && r.l > 0);
  good.sort((a, b) => a.t - b.t);
  return good.filter((r, i) => i === 0 || r.t !== good[i - 1].t);
}

/** Keep only candles whose interval has fully ended; the still-forming candle is dropped. */
export function closedOnly(rows: Candle[], intervalSec: number, nowSec: number): Candle[] {
  return rows.filter((r) => r.t + intervalSec <= nowSec);
}

/** One immutable series object handed to BOTH engines. */
export function freezeSeries(rows: Candle[]): readonly Candle[] {
  return Object.freeze(rows.map((r) => Object.freeze({ ...r })));
}

export async function seriesHash(rows: readonly Candle[]): Promise<string> {
  const text = rows.map((r) => `${r.t},${r.o},${r.h},${r.l},${r.c},${r.v}`).join(';');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
