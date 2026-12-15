import type { Candle } from '../engines/types';

export interface PoolChoice { address: string; label: string; score: number }

const num = (x: unknown): number => (typeof x === 'string' || typeof x === 'number' ? Number(x) : NaN);
const toSec = (x: unknown): number => {
  if (typeof x === 'number') return x > 1e12 ? Math.floor(x / 1000) : x;
  if (typeof x === 'string') {
    if (/^\d+$/.test(x)) return toSec(Number(x));
    const ms = Date.parse(x);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
  }
  return NaN;
};

function arrayOf(json: any, ...keys: string[]): any[] {
  if (Array.isArray(json)) return json;
  for (const k of keys) if (json && Array.isArray(json[k])) return json[k];
  return [];
}

export function parseDexPaprikaCandles(json: any): Candle[] {
  return arrayOf(json, 'ohlcv', 'data', 'results', 'candles').map((r) => ({
    t: toSec(r.time_open ?? r.timestamp ?? r.time), o: num(r.open), h: num(r.high), l: num(r.low), c: num(r.close), v: num(r.volume) || 0,
  }));
}

export function parseGeckoCandles(json: any): Candle[] {
  const list: any[] = json?.data?.attributes?.ohlcv_list ?? [];
  return list.map((r) => ({ t: toSec(r[0]), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), v: num(r[5]) || 0 }));
}

export function pickDexPaprikaPool(json: any): PoolChoice | null {
  const pools = arrayOf(json, 'results', 'pools', 'data');
  const ranked = pools
    .map((p) => ({
      address: String(p.id ?? p.address ?? p.pool_address ?? ''),
      label: Array.isArray(p.tokens) ? p.tokens.map((t: any) => t.symbol).filter(Boolean).join('/') + (p.dex_name ? ` · ${p.dex_name}` : '') : String(p.dex_name ?? p.id ?? ''),
      score: num(p.liquidity_usd) || num(p.volume_usd) || num(p.volume_usd_24h) || num(p.day?.volume_usd) || 0,
    }))
    .filter((p) => p.address);
  ranked.sort((a, b) => b.score - a.score);
  return ranked[0] ?? null;
}

export function pickGeckoPool(json: any): PoolChoice | null {
  const pools: any[] = json?.data ?? [];
  const ranked = pools
    .map((p) => ({ address: String(p.attributes?.address ?? ''), label: String(p.attributes?.name ?? ''), score: num(p.attributes?.reserve_in_usd) || 0 }))
    .filter((p) => p.address);
  ranked.sort((a, b) => b.score - a.score);
  return ranked[0] ?? null;
}

export function errorMessage(body: string): string {
  try {
    const j = JSON.parse(body);
    return String(j.message ?? j.error ?? j.errors?.[0]?.title ?? body).slice(0, 300);
  } catch { return body.slice(0, 300); }
}
