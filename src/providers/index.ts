import { invoke } from '@tauri-apps/api/core';
import type { Candle } from '../engines/types';
import { TF_SECONDS, type Timeframe } from '../series';
import { errorMessage, parseDexPaprikaCandles, parseGeckoCandles, pickDexPaprikaPool, pickGeckoPool } from './parse';

export type ProviderId = 'dexpaprika' | 'geckoterminal';
export const PROVIDER_NAMES: Record<ProviderId, string> = { dexpaprika: 'DexPaprika', geckoterminal: 'GeckoTerminal' };
export type AddressType = 'token' | 'pool';

export interface Fetched { status: number; ms: number; authenticated: boolean; body: string }
export interface SeriesResult { candles: Candle[]; poolAddress: string; poolLabel: string; authenticated: boolean }

async function get(provider: ProviderId, path: string): Promise<{ json: any; authenticated: boolean }> {
  const r = await invoke<Fetched>('provider_get', { provider, path });
  if (r.status < 200 || r.status >= 300) throw new Error(`${PROVIDER_NAMES[provider]} returned ${r.status}: ${errorMessage(r.body)}`);
  try { return { json: JSON.parse(r.body), authenticated: r.authenticated }; }
  catch { throw new Error(`${PROVIDER_NAMES[provider]} returned a response that is not JSON.`); }
}

export async function testConnection(provider: ProviderId): Promise<Fetched> {
  return invoke<Fetched>('provider_get', { provider, path: '/networks' });
}

/** Fetch ONE candle series from ONE provider. Pool resolution and candles use the same provider. */
export async function fetchSeries(provider: ProviderId, address: string, type: AddressType, tf: Timeframe, count: number): Promise<SeriesResult> {
  const addr = encodeURIComponent(address.trim());
  let pool = address.trim();
  let label = 'Pool address';
  let authenticated = false;

  if (type === 'token') {
    const path = provider === 'dexpaprika'
      ? `/networks/solana/pools/search?token_address=${addr}&limit=10`
      : `/networks/solana/tokens/${addr}/pools?page=1`;
    const { json, authenticated: a } = await get(provider, path);
    authenticated = a;
    const choice = provider === 'dexpaprika' ? pickDexPaprikaPool(json) : pickGeckoPool(json);
    if (!choice) throw new Error(`${PROVIDER_NAMES[provider]} found no Solana pool for this token address.`);
    pool = choice.address;
    label = choice.label || 'Top pool';
  }

  const poolEnc = encodeURIComponent(pool);
  const sec = TF_SECONDS[tf];
  if (provider === 'dexpaprika') count = Math.min(count, 366); // DexPaprika per-call cap
  let candles: Candle[];
  if (provider === 'dexpaprika') {
    const start = Math.floor(Date.now() / 1000) - (count + 2) * sec;
    const { json, authenticated: a } = await get(provider, `/networks/solana/pools/${poolEnc}/ohlcv?start=${start}&interval=${tf === '15M' ? '15m' : '1h'}&limit=${count}`);
    authenticated = authenticated || a;
    candles = parseDexPaprikaCandles(json);
  } else {
    const frame = tf === '15M' ? 'minute?aggregate=15' : 'hour?aggregate=1';
    const { json, authenticated: a } = await get(provider, `/networks/solana/pools/${poolEnc}/ohlcv/${frame}&limit=${count}&currency=usd`);
    authenticated = authenticated || a;
    candles = parseGeckoCandles(json);
  }
  return { candles, poolAddress: pool, poolLabel: label, authenticated };
}
