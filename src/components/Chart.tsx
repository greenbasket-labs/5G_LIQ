import { useEffect, useRef } from 'react';
import {
  CandlestickSeries, ColorType, LineSeries, LineStyle, createChart, createSeriesMarkers,
  type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, type SeriesMarker, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import type { Candle, Detection, EngineId } from '../engines/types';
import type { ForecastBundle } from '../predictive/snakes';
import type { AgreementResult } from '../agreement/engine';
import { REJECTION_STRATEGIES, runRejectionStrategies, type RejectionSignal, type RejectionStrategyId } from '../strategies/rejection';

export const ENGINE_COLOR: Record<EngineId, string> = { HUNTER: '#B8570B', TRADER_MIND: '#0B6E8C' };
export const SWEEP_COLOR = '#B3205A';
export const LPE_COLOR = '#1F5FD6';
export const HPE_COLOR = '#7B3FE4';
export const ENGINE_LABEL: Record<EngineId, string> = { HUNTER: 'HUNTER', TRADER_MIND: 'TRADER-MIND' };

interface Props {
  candles: readonly Candle[]; detections: Detection[]; show: Record<EngineId, boolean>; selectedId: string | null;
  lpePath?: { t: number; value: number }[] | null; lpeTarget?: number | null; lpeStop?: number | null; showLpe?: boolean;
  hpePath?: { t: number; value: number }[] | null; hpeTarget?: number | null; hpeStop?: number | null; showHpe?: boolean;
  rejectionSignals?: RejectionSignal[]; showRejection?: Record<RejectionStrategyId, boolean>;
  forecasts?: ForecastBundle[]; historicalForecasts?: HistoricalForecastSnapshot[]; showForecast?: Record<string, boolean>;
  agreement?: AgreementResult | null; showAgreement?: boolean;
}
interface Entry { det: Detection; series: ISeriesApi<'Line'> }
export interface HistoricalForecastSnapshot {
  scanId: number; createdAt: string; forecasts: ForecastBundle[]; agreement?: AgreementResult | null; candles?: Candle[]; detections?: Detection[];
  lpePath?: { t: number; value: number }[] | null; lpe?: { target?: number; stop?: number } | null;
  hpePath?: { t: number; value: number }[] | null; hpe?: { target?: number; stop?: number } | null;
  lpeSnapshot?: Record<string, unknown> | null; hpeSnapshot?: Record<string, unknown> | null;
  lpePathSnapshot?: { t: number; value: number }[] | null; hpePathSnapshot?: { t: number; value: number }[] | null;
}

export default function Chart({ candles, detections, show, selectedId, lpePath = null, lpeTarget = null, lpeStop = null, showLpe = false, hpePath = null, hpeTarget = null, hpeStop = null, showHpe = false, rejectionSignals = [], showRejection = { WICK: true, SWEEP_RECLAIM: true, BODY: true, TWO_CANDLE: true, CONFLUENCE: true }, forecasts = [], historicalForecasts = [], showForecast = {}, agreement = null, showAgreement = true }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const entries = useRef<Entry[]>([]);

  useEffect(() => {
    const chart = createChart(host.current!, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: '#FBFCFC' }, textColor: '#2A3743', fontFamily: 'Bahnschrift, "Segoe UI", sans-serif' },
      grid: { vertLines: { color: '#E7ECEF' }, horzLines: { color: '#E7ECEF' } },
      rightPriceScale: { borderColor: '#CBD5DB' },
      timeScale: { borderColor: '#CBD5DB', timeVisible: true, secondsVisible: false },
      crosshair: { mode: 0 },
    });
    const candle = chart.addSeries(CandlestickSeries, {
      upColor: '#2F7D5B', downColor: '#B5443A', borderVisible: false, wickUpColor: '#2F7D5B', wickDownColor: '#B5443A',
    });
    chartRef.current = chart; candleRef.current = candle; markersRef.current = createSeriesMarkers(candle, []);
    return () => { chart.remove(); chartRef.current = null; };
  }, []);

  // Rebuild everything when a new scan arrives. Both engines draw on the SAME candle series.
  useEffect(() => {
    const chart = chartRef.current, candle = candleRef.current;
    if (!chart || !candle) return;
    entries.current.forEach((e) => chart.removeSeries(e.series));
    entries.current = [];
    candle.setData(candles.map((c) => ({ time: c.t as UTCTimestamp, open: c.o, high: c.h, low: c.l, close: c.c })));
    if (candles.length) {
      const min = Math.min(...candles.map((c) => c.l));
      const precision = Math.min(12, Math.max(2, Math.ceil(-Math.log10(min)) + 4));
      candle.applyOptions({ priceFormat: { type: 'price', precision, minMove: Math.pow(10, -precision) } });
    }
    const end = candles.length ? candles[candles.length - 1].t : 0;
    for (const det of detections) {
      if (det.kind === 'SWEEP') continue;
      const strong = det.kind === 'EQL' || det.kind === 'EQH' || det.kind === 'POOL';
      const series = chart.addSeries(LineSeries, {
        color: ENGINE_COLOR[det.engine], lineWidth: strong ? 2 : 1, lineStyle: strong ? LineStyle.Solid : LineStyle.Dotted,
        lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
      });
      series.setData([{ time: candles[det.firstIdx].t as UTCTimestamp, value: det.level }, { time: end as UTCTimestamp, value: det.level }]);
      entries.current.push({ det, series });
    }
    // Historical HUNTER/TRADER-MIND levels are immutable per-scan overlays, anchored to their own candle timestamps.
    for (const snap of historicalForecasts) {
      const oldCandles = snap.candles ?? [];
      for (const det of snap.detections ?? []) {
        if (det.kind === 'SWEEP' || !oldCandles.length || !show[det.engine]) continue;
        const start = oldCandles[det.firstIdx]?.t, finish = oldCandles[oldCandles.length - 1]?.t;
        if (start == null || finish == null) continue;
        const series = chart.addSeries(LineSeries, { color: ENGINE_COLOR[det.engine], lineWidth: 1,
          lineStyle: LineStyle.Dotted, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
        series.setData([{ time: start as UTCTimestamp, value: det.level }, { time: finish as UTCTimestamp, value: det.level }]);
        entries.current.push({ det, series });
      }
    }
    chart.timeScale().fitContent();
  }, [candles, detections, historicalForecasts, show]);

  // Visibility + selection: pure display, never touches data or detection results.
  useEffect(() => {
    entries.current.forEach(({ det, series }) => {
      const strong = det.kind === 'EQL' || det.kind === 'EQH' || det.kind === 'POOL';
      const sel = det.id === selectedId;
      series.applyOptions({ visible: show[det.engine], lineWidth: (sel ? 4 : strong ? 2 : 1) as 1 | 2 | 3 | 4 });
    });
    const markers: SeriesMarker<Time>[] = [];
    for (const det of detections) {
      if (!show[det.engine]) continue;
      const high = det.side === 'high';
      const position = high ? 'aboveBar' : 'belowBar';
      if (det.kind === 'SWEEP') {
        markers.push({ time: candles[det.markerIdx].t as UTCTimestamp, position, color: SWEEP_COLOR, shape: 'circle', text: 'SW' });
        continue;
      }
      for (const p of det.evidence.pivots) {
        const lastPivot = p.idx === det.markerIdx;
        markers.push({
          time: candles[p.idx].t as UTCTimestamp, position, color: ENGINE_COLOR[det.engine],
          shape: det.engine === 'HUNTER' ? (high ? 'arrowDown' : 'arrowUp') : 'square',
          text: lastPivot ? (det.kind === 'POOL' ? 'POOL' : det.kind) : '',
        });
      }
    }
    for (const sig of rejectionSignals) {
      if (!showRejection[sig.strategy]) continue;
      const meta = REJECTION_STRATEGIES.find(x => x.id === sig.strategy)!;
      markers.push({ time: candles[sig.signalIndex].t as UTCTimestamp, position: sig.side === 'low' ? 'belowBar' : 'aboveBar', color: meta.color, shape: 'circle', text: meta.name.split(/[- ]/).map(x => x[0]).join('').slice(0, 3) });
    }
    // Historical detection and rejection markers remain attached to the original scan timestamps.
    for (const snap of historicalForecasts) {
      const oldCandles = snap.candles ?? [];
      for (const det of snap.detections ?? []) {
        if (!show[det.engine] || !oldCandles.length) continue;
        const high = det.side === 'high';
        if (det.kind === 'SWEEP') {
          const t = oldCandles[det.markerIdx]?.t;
          if (t != null) markers.push({ time: t as UTCTimestamp, position: high ? 'aboveBar' : 'belowBar', color: SWEEP_COLOR, shape: 'circle', text: 'SW' });
        } else for (const p of det.evidence.pivots) {
          const t = oldCandles[p.idx]?.t;
          if (t != null) markers.push({ time: t as UTCTimestamp, position: high ? 'aboveBar' : 'belowBar', color: ENGINE_COLOR[det.engine],
            shape: det.engine === 'HUNTER' ? (high ? 'arrowDown' : 'arrowUp') : 'square', text: p.idx === det.markerIdx ? det.kind : '' });
        }
      }
      // Rejection strategies are deterministic from the original scan's immutable candles and detections.
      if (oldCandles.length) {
        const oldSignals = (runRejectionStrategies(oldCandles, snap.detections ?? []));
        for (const sig of oldSignals) if (showRejection[sig.strategy]) {
          const meta = REJECTION_STRATEGIES.find(x => x.id === sig.strategy)!;
          const t = oldCandles[sig.signalIndex]?.t;
          if (t != null) markers.push({ time: t as UTCTimestamp, position: sig.side === 'low' ? 'belowBar' : 'aboveBar', color: meta.color, shape: 'circle', text: meta.name.split(/[- ]/).map(x => x[0]).join('').slice(0, 3) });
        }
      }
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    markersRef.current?.setMarkers(markers);
  }, [show, selectedId, detections, candles, rejectionSignals, showRejection, historicalForecasts]);

  // Liquidity Projection Engine layer: its own series, recreated from its own inputs; never touches engine series or markers.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !showLpe || !lpePath || lpePath.length < 2) return;
    const s = chart.addSeries(LineSeries, { color: LPE_COLOR, lineWidth: 3, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
    s.setData(lpePath.map((p) => ({ time: p.t as UTCTimestamp, value: p.value })));
    const lines: IPriceLine[] = [];
    if (lpeTarget !== null) lines.push(s.createPriceLine({ price: lpeTarget, color: LPE_COLOR, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'LPE target' }));
    if (lpeStop !== null) lines.push(s.createPriceLine({ price: lpeStop, color: LPE_COLOR, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: 'LPE stop' }));
    chart.timeScale().fitContent();
    return () => { try { lines.forEach((l) => s.removePriceLine(l)); chart.removeSeries(s); } catch { /* chart already disposed */ } };
  }, [showLpe, lpePath, lpeTarget, lpeStop, candles]);

  // History Prediction Engine layer (own series and colour; independent of the LPE layer above).
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !showHpe || !hpePath || hpePath.length < 2) return;
    const s = chart.addSeries(LineSeries, { color: HPE_COLOR, lineWidth: 3, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
    s.setData(hpePath.map((p) => ({ time: p.t as UTCTimestamp, value: p.value })));
    const lines: IPriceLine[] = [];
    if (hpeTarget !== null) lines.push(s.createPriceLine({ price: hpeTarget, color: HPE_COLOR, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'HPE target' }));
    if (hpeStop !== null) lines.push(s.createPriceLine({ price: hpeStop, color: HPE_COLOR, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: 'HPE stop' }));
    chart.timeScale().fitContent();
    return () => { try { lines.forEach((l) => s.removePriceLine(l)); chart.removeSeries(s); } catch { /* chart already disposed */ } };
  }, [showHpe, hpePath, hpeTarget, hpeStop, candles]);


  // Earlier LPE and HPE projections remain visible with their original scan's target and stop levels.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const created: ISeriesApi<'Line'>[] = [];
    for (const snap of historicalForecasts) {
      for (const item of [
        { path: snap.lpePath, target: snap.lpe?.target, stop: snap.lpe?.stop, color: LPE_COLOR, title: 'LPE', visible: showLpe },
        { path: snap.hpePath, target: snap.hpe?.target, stop: snap.hpe?.stop, color: HPE_COLOR, title: 'HPE', visible: showHpe },
      ]) {
        if (!item.visible || !item.path || item.path.length < 2) continue;
        const series = chart.addSeries(LineSeries, { color: item.color, lineWidth: 1, lineStyle: LineStyle.Dashed,
          lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
        series.setData(item.path.map(p => ({ time: p.t as UTCTimestamp, value: p.value })));
        if (item.target != null) series.createPriceLine({ price: item.target, color: item.color, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: `${item.title} old target` });
        if (item.stop != null) series.createPriceLine({ price: item.stop, color: item.color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: `${item.title} old stop` });
        created.push(series);
      }
    }
    chart.timeScale().fitContent();
    return () => { for (const series of created) { try { chart.removeSeries(series); } catch { /* chart disposed */ } } };
  }, [historicalForecasts, candles, showLpe, showHpe]);

  // Earlier saved scans remain visible as thinner, timestamp-anchored paths.
  // They are separate chart series and are never recomputed from the newest candles.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const created: ISeriesApi<'Line'>[] = [];
    for (const snapshot of historicalForecasts) {
      for (const bundle of snapshot.forecasts) {
        if (!showForecast[bundle.engine]) continue;
        for (const path of [bundle.main, bundle.alternative]) {
          if (!path.points || path.points.length < 2) continue;
          const series = chart.addSeries(LineSeries, {
            color: bundle.color, lineWidth: 1,
            lineStyle: path.label === 'MAIN' ? LineStyle.Solid : LineStyle.Dashed,
            lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
          });
          series.setData(path.points.map(p => ({ time: p.t as UTCTimestamp, value: p.value })));
          created.push(series);
        }
      }
    }
    if (created.length) chart.timeScale().fitContent();
    return () => { for (const series of created) { try { chart.removeSeries(series); } catch { /* chart disposed */ } } };
  }, [historicalForecasts, showForecast, candles]);

  // Predictive snake overlays are independent visual layers. Main paths are solid; alternatives are dashed.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const created: ISeriesApi<'Line'>[] = [];
    for (const bundle of forecasts) {
      if (!showForecast[bundle.engine]) continue;
      for (const path of [bundle.main, bundle.alternative]) {
        const series = chart.addSeries(LineSeries, {
          color: bundle.color, lineWidth: path.label === 'MAIN' ? 3 : 2,
          lineStyle: path.label === 'MAIN' ? LineStyle.Solid : LineStyle.Dashed,
          lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: true,
        });
        series.setData(path.points.map(p => ({ time: p.t as UTCTimestamp, value: p.value })));
        created.push(series);
      }
    }
    if (created.length) chart.timeScale().fitContent();
    return () => { for (const series of created) { try { chart.removeSeries(series); } catch { /* chart disposed */ } } };
  }, [forecasts, showForecast, candles]);

  // Historical Agreement Snakes are immutable scan-time snapshots. They are
  // drawn at their original timestamps and are never rebuilt from newer candles.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !showAgreement) return;
    const created: ISeriesApi<'Line'>[] = [];
    for (const snapshot of historicalForecasts) {
      const saved = snapshot.agreement;
      if (!saved || saved.status !== 'READY' || !saved.path || saved.path.length < 2) continue;
      const color = saved.direction === 'BULLISH' ? '#0F8B72' : '#C43D5B';
      const series = chart.addSeries(LineSeries, {
        color, lineWidth: 2, lineStyle: LineStyle.Dashed,
        lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
      });
      series.setData(saved.path.map(p => ({ time: p.t as UTCTimestamp, value: p.value })));
      created.push(series);
    }
    if (created.length) chart.timeScale().fitContent();
    return () => { for (const series of created) { try { chart.removeSeries(series); } catch { /* chart disposed */ } } };
  }, [historicalForecasts, showAgreement, candles]);

  // Agreement Snake: a separate, independently switchable chart layer.
  // Its points use the current scan's own timeframe timestamps.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !showAgreement || !agreement || agreement.status !== 'READY' || agreement.path.length < 2) return;
    const color = agreement.direction === 'BULLISH' ? '#0F8B72' : '#C43D5B';
    const series = chart.addSeries(LineSeries, {
      color, lineWidth: 4, lineStyle: LineStyle.Solid,
      lastValueVisible: true, priceLineVisible: false, crosshairMarkerVisible: true,
    });
    series.setData(agreement.path.map(p => ({ time: p.t as UTCTimestamp, value: p.value })));
    return () => { try { chart.removeSeries(series); } catch { /* chart already disposed */ } };
  }, [agreement, showAgreement, candles]);

  return <div ref={host} className="chart" />;
}
