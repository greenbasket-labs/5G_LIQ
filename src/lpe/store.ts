import { invoke } from '@tauri-apps/api/core';
import type { Candle, Detection } from '../engines/types';
import { buildProjection, evaluate, LPE_DEFAULTS, type LpeParams, type Prediction } from './lpe';

const apply = (p: Prediction, candles: readonly Candle[]): Prediction => ({ ...p, ...evaluate(p, candles) });

/**
 * Called once per manual SCAN. 1) Settles earlier open predictions for this pool/timeframe against the new candles and records outcomes.
 * 2) Reuses a still-VALID prediction, otherwise creates and stores a new one (if a setup exists).
 */
export async function runLpe(
  candles: readonly Candle[], detections: readonly Detection[], pool: string, timeframe: string, params: LpeParams = LPE_DEFAULTS,
): Promise<{ prediction: Prediction | null; created: boolean }> {
  const open = (await invoke<Prediction[]>('lpe_find_open', { poolAddress: pool, timeframe })).filter((p) => (p.engine ?? 'LPE') === 'LPE');
  let reuse: Prediction | null = null;
  for (const old of open) {
    const next = apply(old, candles);
    if (next.status !== 'VALID') await invoke('lpe_update', { id: old.id, record: JSON.stringify(next) });
    else if (!reuse) reuse = next;
  }
  if (reuse) return { prediction: reuse, created: false };

  const proposal = buildProjection(candles, detections, params);
  if (!proposal) return { prediction: null, created: false };
  const fresh: Prediction = {
    ...proposal, engine: 'LPE', createdAt: new Date().toISOString(), pool, timeframe, scanId: null,
    status: 'VALID', barsElapsed: 0, resolvedT: null, resolvedPrice: null, note: '',
  };
  fresh.id = await invoke<number>('lpe_save', { record: JSON.stringify(fresh) });
  return { prediction: fresh, created: true };
}

export async function linkScan(p: Prediction, scanId: number): Promise<void> {
  if (p.id === undefined) return;
  await invoke('lpe_update', { id: p.id, record: JSON.stringify({ ...p, scanId }) });
}
export const getPrediction = (id: number) => invoke<Prediction>('lpe_get', { id });
export const listPredictions = () => invoke<Prediction[]>('lpe_list');
