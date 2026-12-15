import { invoke } from '@tauri-apps/api/core';
import type { HunterParams } from '../engines/hunter';
import type { TraderMindParams } from '../engines/tradermind';
import type { Candle, Detection } from '../engines/types';
import { fetchSeries, type ProviderId } from '../providers';
import { evaluate, type Prediction } from '../lpe/lpe';
import { closedOnly, normalize, TF_SECONDS, type Timeframe } from '../series';
import { buildHpeProjection, HPE_DEFAULTS, type HpeParams, type Study } from './hpe';
import { addSamples, finishAggregator, newAggregator, studySeries } from './study';

export const getLatestStudy = (timeframe: string) => invoke<Study | null>('hpe_latest_study', { timeframe });

const apply = (p: Prediction, candles: readonly Candle[]): Prediction => ({ ...p, ...evaluate(p, candles) });

/** Once per manual SCAN: settle earlier HPE predictions for this pool/timeframe, then reuse a VALID one or create a new one from the latest study. */
export async function runHpe(
  candles: readonly Candle[], detections: readonly Detection[], pool: string, timeframe: string, tfMinutes: number, params: HpeParams = HPE_DEFAULTS,
): Promise<{ prediction: Prediction | null; created: boolean; note: string }> {
  const open = (await invoke<Prediction[]>('lpe_find_open', { poolAddress: pool, timeframe })).filter((p) => p.engine === 'HPE');
  let reuse: Prediction | null = null;
  for (const old of open) {
    const next = apply(old, candles);
    if (next.status !== 'VALID') await invoke('lpe_update', { id: old.id, record: JSON.stringify(next) });
    else if (!reuse) reuse = next;
  }
  if (reuse) return { prediction: reuse, created: false, note: '' };

  const study = await getLatestStudy(timeframe);
  if (!study) return { prediction: null, created: false, note: `no ${timeframe} history study yet` };
  const pr = buildHpeProjection(candles, detections, study, tfMinutes, params);
  if (!pr) return { prediction: null, created: false, note: 'no setup' };
  const fresh: Prediction = {
    engine: 'HPE', createdAt: new Date().toISOString(), pool, timeframe, scanId: null,
    direction: pr.direction, entryPrice: pr.entryPrice, target: pr.target, stop: pr.stop, atr: pr.atr, createdT: pr.createdT, expiryBars: pr.expiryBars,
    basis: { mode: 'DRAW', targetId: pr.targetId, stopId: null, sweepId: null }, params: { ...params },
    hpe: { probability: pr.probability, samples: pr.samples, horizonHours: pr.horizonHours, studyId: study.id ?? null, levelClass: pr.levelClass, bucket: pr.bucket },
    status: 'VALID', barsElapsed: 0, resolvedT: null, resolvedPrice: null, note: '',
  };
  fresh.id = await invoke<number>('lpe_save', { record: JSON.stringify(fresh) });
  return { prediction: fresh, created: true, note: '' };
}

export interface StudyProgress { done: number; total: number; ok: number; failed: number; samples: number; current: string; lastError: string }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Manual, bounded batch: one pool lookup + one candle request per token, paced to respect provider rate limits.
 * Runs only while the Study window is open and only after the user presses Run; there is no background or repeated run.
 */
export async function runStudy(
  mints: string[], provider: ProviderId, timeframe: Timeframe, candleCount: number, hunter: HunterParams, tm: TraderMindParams,
  onProgress: (p: StudyProgress) => void, signal: { aborted: boolean },
): Promise<Study> {
  const tfMinutes = TF_SECONDS[timeframe] / 60;
  const agg = newAggregator();
  const prog: StudyProgress = { done: 0, total: mints.length, ok: 0, failed: 0, samples: 0, current: '', lastError: '' };
  const pace = provider === 'geckoterminal' ? 2300 : 700;
  for (const mint of mints) {
    if (signal.aborted) break;
    prog.current = mint; onProgress({ ...prog });
    let done = false;
    for (let attempt = 0; attempt < 2 && !done && !signal.aborted; attempt++) {
      try {
        const r = await fetchSeries(provider, mint, 'token', timeframe, candleCount);
        const closed = closedOnly(normalize(r.candles), TF_SECONDS[timeframe], Math.floor(Date.now() / 1000));
        if (closed.length < 60) throw new Error(`only ${closed.length} closed candles`);
        addSamples(agg, studySeries(closed, tfMinutes, hunter, tm));
        prog.ok++; done = true;
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        if (attempt === 0 && /429|rate/i.test(msg)) { await sleep(15000); continue; }
        prog.failed++; prog.lastError = msg.slice(0, 160); done = true;
      }
    }
    prog.done++; prog.samples = agg.samples; onProgress({ ...prog });
    await sleep(pace);
  }
  const study: Study = {
    createdAt: new Date().toISOString(), provider, timeframe, tokensRequested: mints.length, tokensOk: prog.ok, tokensFailed: prog.failed,
    samples: agg.samples, cells: finishAggregator(agg),
  };
  if (prog.ok > 0) study.id = await invoke<number>('hpe_save_study', { record: JSON.stringify(study) });
  return study;
}
