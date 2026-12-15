import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import Chart, { ENGINE_COLOR, ENGINE_LABEL, HPE_COLOR, LPE_COLOR, SWEEP_COLOR, type HistoricalForecastSnapshot } from './components/Chart';
import SettingsModal from './components/Settings';
import LpeBadge from './components/LpeBadge';
import LpeRecord from './components/LpeRecord';
import HpeStudy from './components/HpeStudy';
import { buildHpePath } from './hpe/hpe';
import { runHpe } from './hpe/store';
import { buildPath, LPE_DEFAULTS, lpeLastAtr, type Prediction } from './lpe/lpe';
import { getPrediction, linkScan, runLpe } from './lpe/store';
import { runHunter, type HunterParams } from './engines/hunter';
import { runTraderMind, type TraderMindParams } from './engines/tradermind';
import type { Candle, Detection, EngineId } from './engines/types';
import { fetchSeries, PROVIDER_NAMES, type AddressType, type ProviderId } from './providers';
import { closedOnly, freezeSeries, normalize, seriesHash, TF_SECONDS, type Timeframe } from './series';
import { fmtPrice, fmtTime, loadSettings, saveSettings, type Settings } from './settings';
import { REJECTION_STRATEGIES, runRejectionStrategies, type RejectionStrategyId } from './strategies/rejection';
import { FORECAST_META, runPredictiveSnakes, type ForecastBundle, type ForecastEngineId } from './predictive/snakes';
import S5Lab from './components/S5Lab';
import { buildAgreement, type AgreementResult } from './agreement/engine';

interface ScanRecord {
  id?: number; createdAt: string; provider: ProviderId; input: string; addressType: AddressType; poolAddress: string; poolLabel: string;
  timeframe: Timeframe; candleCount: number; seriesHash: string; authenticated: boolean;
  params: { hunter: HunterParams; traderMind: TraderMindParams }; hunterCount: number; tmCount: number;
  candles: Candle[]; detections: Detection[]; forecasts?: ForecastBundle[]; agreement?: AgreementResult; lpeId?: number | null; hpeId?: number | null;
  lpeSnapshot?: Prediction | null; hpeSnapshot?: Prediction | null; lpePathSnapshot?: { t: number; value: number }[] | null; hpePathSnapshot?: { t: number; value: number }[] | null;
}
interface HistoryRow { id: number; created_at: string; provider: ProviderId; input: string; address_type: AddressType; pool_address: string; timeframe: Timeframe; candle_count: number; hunter_count: number; tm_count: number; forecast_count: number }

const short = (s: string) => (s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-6)}` : s);
const ENGINES: EngineId[] = ['HUNTER', 'TRADER_MIND'];

export default function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [activeTab, setActiveTab] = useState<'detector' | 's5'>('detector');
  const [scan, setScan] = useState<ScanRecord | null>(null);
  const [show, setShow] = useState<Record<EngineId, boolean>>({ HUNTER: true, TRADER_MIND: true });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [history, setHistory] = useState<HistoryRow[] | null>(null);
  const [showLpe, setShowLpe] = useState(true);
  const [lpe, setLpe] = useState<Prediction | null>(null);
  const [showLpeRecord, setShowLpeRecord] = useState(false);
  const [showHpe, setShowHpe] = useState(true);
  const [hpe, setHpe] = useState<Prediction | null>(null);
  const [hpeNote, setHpeNote] = useState('run a history study');
  const [showHpeRecord, setShowHpeRecord] = useState(false);
  const [showStudy, setShowStudy] = useState(false);
  const [showRejection, setShowRejection] = useState<Record<RejectionStrategyId, boolean>>({ WICK: true, SWEEP_RECLAIM: true, BODY: true, TWO_CANDLE: true, CONFLUENCE: true });
  const [showForecast, setShowForecast] = useState<Record<ForecastEngineId, boolean>>({ SNAKE_TREND: true, SNAKE_LIQUIDITY: true, SNAKE_MOMENTUM: true });
  const [showAgreementSnake, setShowAgreementSnake] = useState(true);
  const [historicalForecasts, setHistoricalForecasts] = useState<HistoricalForecastSnapshot[]>([]);

  useEffect(() => saveSettings(settings), [settings]);
  const patch = (p: Partial<Settings>) => setSettings((s) => ({ ...s, ...p }));

  async function loadTokenEvidence(input: string, timeframe: Timeframe, excludeScanId?: number) {
    const saved = await invoke<HistoricalForecastSnapshot[]>('list_token_forecasts', { input, timeframe });
    const snapshots = saved.filter(x => x.scanId !== excludeScanId).map((snap: any) => {
      const oldCandles = (snap.candles ?? []) as Candle[];
      const oldDetections = (snap.detections ?? []) as Detection[];
      const oldLpe = snap.lpeSnapshot ? { ...snap.lpeSnapshot } as Prediction : snap.lpe ? { ...snap.lpe } as Prediction : null;
      const oldHpe = snap.hpeSnapshot ? { ...snap.hpeSnapshot } as Prediction : snap.hpe ? { ...snap.hpe } as Prediction : null;
      return {
        ...snap,
        lpe: oldLpe, hpe: oldHpe,
        lpePath: snap.lpePathSnapshot ?? (oldLpe ? buildPath(oldLpe, oldCandles, lpeLastAtr(oldCandles, oldLpe.params?.atrPeriod ?? 14), oldDetections) : null),
        hpePath: snap.hpePathSnapshot ?? (oldHpe ? buildHpePath(oldHpe, oldCandles, lpeLastAtr(oldCandles, 14), oldDetections) : null),
      };
    });
    setHistoricalForecasts(snapshots);
  }

  async function runScan() {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const { address, addressType, timeframe, provider } = settings;
      if (!address.trim()) throw new Error('Enter a Solana token mint or pool address first.');
      const r = await fetchSeries(provider, address, addressType, timeframe, settings.candleCount);
      const closed = closedOnly(normalize(r.candles), TF_SECONDS[timeframe], Math.floor(Date.now() / 1000));
      if (closed.length < 12) throw new Error(`${PROVIDER_NAMES[provider]} returned only ${closed.length} closed ${timeframe} candles. Try the other provider, a busier pool, or add an API key for longer history.`);
      // ONE frozen series, handed to BOTH engines.
      const series = freezeSeries(closed);
      const hash = await seriesHash(series);
      const hunter = runHunter(series, settings.hunter);
      const tm = runTraderMind(series, settings.traderMind);
      // LPE is independent: it only reads the finished detections. A failure here never blocks the scan.
      let hpeResult: { prediction: Prediction | null; created: boolean; note: string } = { prediction: null, created: false, note: 'unavailable' };
      let lpeResult: { prediction: Prediction | null; created: boolean } = { prediction: null, created: false };
      try { lpeResult = await runLpe(series, [...hunter, ...tm], r.poolAddress, timeframe, LPE_DEFAULTS); } catch (e) { console.error('LPE failed', e); }
      try { hpeResult = await runHpe(series, [...hunter, ...tm], r.poolAddress, timeframe, TF_SECONDS[timeframe] / 60); } catch (e) { console.error('HPE failed', e); }
      // Freeze all three forecast bundles into this scan snapshot before persistence.
      const forecastSnapshot = runPredictiveSnakes(series, TF_SECONDS[timeframe]);
      const rejectionSnapshot = runRejectionStrategies(series, [...hunter, ...tm]);
      const agreementSnapshot = buildAgreement(series, timeframe, [...hunter, ...tm], rejectionSnapshot, forecastSnapshot, lpeResult.prediction, hpeResult.prediction ? { direction: hpeResult.prediction.direction, samples: hpeResult.prediction.hpe?.samples ?? 0 } : null);
      const record: ScanRecord = {
        createdAt: new Date().toISOString(), provider, input: address.trim(), addressType, poolAddress: r.poolAddress, poolLabel: r.poolLabel,
        timeframe, candleCount: series.length, seriesHash: hash, authenticated: r.authenticated,
        params: { hunter: settings.hunter, traderMind: settings.traderMind }, hunterCount: hunter.length, tmCount: tm.length,
        candles: [...series], detections: [...hunter, ...tm], forecasts: forecastSnapshot, agreement: agreementSnapshot, lpeId: lpeResult.prediction?.id ?? null, hpeId: hpeResult.prediction?.id ?? null,
        lpeSnapshot: lpeResult.prediction ? { ...lpeResult.prediction } : null, hpeSnapshot: hpeResult.prediction ? { ...hpeResult.prediction } : null,
        lpePathSnapshot: lpeResult.prediction ? buildPath(lpeResult.prediction, series, lpeLastAtr(series, lpeResult.prediction.params?.atrPeriod ?? 14), [...hunter, ...tm]) : null,
        hpePathSnapshot: hpeResult.prediction ? buildHpePath(hpeResult.prediction, series, lpeLastAtr(series, 14), [...hunter, ...tm]) : null,
      };
      record.id = await invoke<number>('save_scan', { record: JSON.stringify(record) });
      if (lpeResult.created && lpeResult.prediction) { try { await linkScan(lpeResult.prediction, record.id); } catch { /* link is informational */ } }
      if (hpeResult.created && hpeResult.prediction) { try { await linkScan(hpeResult.prediction, record.id); } catch { /* link is informational */ } }
      setScan(record); setSelectedId(null); setLpe(lpeResult.prediction); setHpe(hpeResult.prediction); setHpeNote(hpeResult.note);
      try { await loadTokenEvidence(address.trim(), timeframe, record.id); }
      catch (e) { console.error('Could not load earlier token chart evidence', e); setHistoricalForecasts([]); }
    } catch (e) { setError(String((e as Error)?.message ?? e)); }
    setBusy(false);
  }

  async function openHistory() {
    try { setHistory(await invoke<HistoryRow[]>('list_scans')); } catch (e) { setError(String(e)); }
  }
  function prepareRescan(h: HistoryRow) {
    setSettings((s) => ({ ...s, address: h.input, addressType: h.address_type, timeframe: h.timeframe, provider: h.provider }));
    setHistory(null);
    setLpe(null); setHpe(null); setSelectedId(null);
    setError('Previous scan loaded into the scan controls. Press SCAN when you are ready to fetch fresh candles. The saved prediction remains in History.');
  }

  async function loadScan(id: number) {
    try {
      const rec: ScanRecord = JSON.parse(await invoke<string>('load_scan', { id }));
      rec.id = id; setScan(rec); setSelectedId(null); setHistory(null); setError(null);
      try { await loadTokenEvidence(rec.input, rec.timeframe, id); }
      catch (e) { console.error('Could not load earlier token chart evidence', e); setHistoricalForecasts([]); }
      setLpe(rec.lpeId ? await getPrediction(rec.lpeId).catch(() => null) : null);
      setHpe(rec.hpeId ? await getPrediction(rec.hpeId).catch(() => null) : null); setHpeNote('no setup');
    } catch (e) { setError(String(e)); }
  }

  const candles = useMemo(() => scan?.candles ?? [], [scan]);
  const detections = useMemo(() => scan?.detections ?? [], [scan]);
  const lpePath = useMemo(() => (lpe && candles.length ? buildPath(lpe, candles, lpeLastAtr(candles, lpe.params.atrPeriod), detections) : null), [lpe, candles, detections]);
  const hpePath = useMemo(() => (hpe && candles.length ? buildHpePath(hpe, candles, lpeLastAtr(candles, 14), detections) : null), [hpe, candles, detections]);
  const rejectionSignals = useMemo(() => runRejectionStrategies(candles, detections), [candles, detections]);
  // Prefer the exact persisted forecast snapshot. Recompute only for legacy scans saved before forecast history existed.
  const forecasts = useMemo(() => scan ? (scan.forecasts ?? runPredictiveSnakes(candles, TF_SECONDS[scan.timeframe])) : [], [scan, candles]);
  const agreement = useMemo(() => scan?.agreement ?? (scan ? buildAgreement(candles, scan.timeframe, detections, rejectionSignals, forecasts, lpe, hpe) : null), [scan, candles, detections, rejectionSignals, forecasts, lpe, hpe]);
  const selected = detections.find((d) => d.id === selectedId) ?? null;
  const listed = detections.filter((d) => show[d.engine]);
  const count = (e: EngineId) => detections.filter((d) => d.engine === e).length;

  return (
    <div className="app">
      <header className="bar">
        <h1>Liquidity Detector</h1>
        <select aria-label="Address type" value={settings.addressType} onChange={(e) => patch({ addressType: e.target.value as AddressType })}>
          <option value="token">Token mint</option><option value="pool">Pool address</option>
        </select>
        <input className="addr" spellCheck={false} placeholder="Solana address" value={settings.address} onChange={(e) => patch({ address: e.target.value })}
          onKeyDown={(e) => e.key === 'Enter' && runScan()} />
        <div className="seg">
          {(['15M', '1H'] as Timeframe[]).map((tf) => <button key={tf} className={settings.timeframe === tf ? 'active' : ''} onClick={() => patch({ timeframe: tf })}>{tf}</button>)}
        </div>
        <select aria-label="Candle provider" value={settings.provider} onChange={(e) => patch({ provider: e.target.value as ProviderId })}>
          {(Object.keys(PROVIDER_NAMES) as ProviderId[]).map((p) => <option key={p} value={p}>{PROVIDER_NAMES[p]}</option>)}
        </select>
        <button className="scan" onClick={runScan} disabled={busy}>{busy ? 'Scanning…' : 'SCAN'}</button>
        <button onClick={() => setActiveTab('detector')} className={activeTab === 'detector' ? 'tab-active' : ''}>Detector</button>
        <button onClick={() => setActiveTab('s5')} className={activeTab === 's5' ? 'tab-active' : ''}>S5 Historical Lab</button>
        <button onClick={openHistory}>History</button>
        <button onClick={() => setShowSettings(true)}>Settings</button>
      </header>

      {error && <div className="banner" role="alert">{error}<button onClick={() => setError(null)}>Dismiss</button></div>}

      {activeTab === 's5' ? <S5Lab /> : <main className="main">
        <section className="chartwrap">
          <div className="toggles">
            {ENGINES.map((e) => (
              <button key={e} role="switch" aria-checked={show[e]} className={`toggle ${show[e] ? 'on' : ''}`} style={{ ['--c' as string]: ENGINE_COLOR[e] }}
                onClick={() => setShow((s) => ({ ...s, [e]: !s[e] }))}>
                <i />{ENGINE_LABEL[e]} <b>{show[e] ? 'ON' : 'OFF'}</b>
              </button>
            ))}
            <button role="switch" aria-checked={showLpe} className={`toggle ${showLpe ? 'on' : ''}`} style={{ ['--c' as string]: LPE_COLOR }} onClick={() => setShowLpe((v) => !v)}>
              <i />LPE <b>{showLpe ? 'ON' : 'OFF'}</b>
            </button>
            <button role="switch" aria-checked={showHpe} className={`toggle ${showHpe ? 'on' : ''}`} style={{ ['--c' as string]: HPE_COLOR }} onClick={() => setShowHpe((v) => !v)}>
              <i />HPE <b>{showHpe ? 'ON' : 'OFF'}</b>
            </button>
            {REJECTION_STRATEGIES.map((strategy) => <button key={strategy.id} role="switch" aria-checked={showRejection[strategy.id]} title={strategy.description} className={`toggle ${showRejection[strategy.id] ? 'on' : ''}`} style={{ ['--c' as string]: strategy.color }} onClick={() => setShowRejection(v => ({ ...v, [strategy.id]: !v[strategy.id] }))}><i />{strategy.name}<b>{showRejection[strategy.id] ? 'ON' : 'OFF'}</b></button>)}
            <div className="forecast-controls" aria-label="Predictive forecast visibility">
              <span className="forecast-controls-title">PREDICTIVE PATHS</span>
              {Object.entries(FORECAST_META).map(([id, meta]) => {
                const visible = showForecast[id as ForecastEngineId];
                return <button key={id} type="button" role="switch" aria-checked={visible}
                  aria-label={`${visible ? 'Hide' : 'Show'} ${meta.name}`}
                  className={`forecast-toggle ${visible ? 'on' : ''}`}
                  style={{ ['--c' as string]: meta.color }}
                  onClick={() => setShowForecast(v => ({ ...v, [id]: !v[id as ForecastEngineId] }))}>
                  <i /><span>{meta.name}</span><b>{visible ? 'HIDE' : 'SHOW'}</b>
                </button>;
              })}
            </div>
            <button type="button" role="switch" aria-checked={showAgreementSnake}
              aria-label={`${showAgreementSnake ? 'Hide' : 'Show'} Agreement Snake`}
              className={`forecast-toggle ${showAgreementSnake ? 'on' : ''}`}
              style={{ ['--c' as string]: agreement?.direction === 'BEARISH' ? '#C43D5B' : '#0F8B72' }}
              onClick={() => setShowAgreementSnake(v => !v)}>
              <i /><span>Agreement Snake</span><b>{showAgreementSnake ? 'ON' : 'OFF'}</b>
            </button>
            <span className="legend">Arrows: HUNTER · Squares: TRADER-MIND · Strategy Lab signals use closed candles · Times UTC</span>
          </div>
          {candles.length === 0 && <div className="empty"><p>Enter a Solana token mint or pool address, choose a timeframe, then press SCAN.</p><p>Nothing runs until you do.</p></div>}
          {showLpe && candles.length > 0 && <LpeBadge prediction={lpe} onRecord={() => setShowLpeRecord(true)} />}
          {showHpe && candles.length > 0 && <LpeBadge label="HPE" color={HPE_COLOR} top={showLpe ? 100 : 60} prediction={hpe} note={hpeNote} onRecord={() => setShowHpeRecord(true)} onStudy={() => setShowStudy(true)} />}
          <Chart candles={candles} detections={detections} show={show} selectedId={selectedId}
            lpePath={lpePath} lpeTarget={lpe?.target ?? null} lpeStop={lpe?.stop ?? null} showLpe={showLpe}
            hpePath={hpePath} hpeTarget={hpe?.target ?? null} hpeStop={hpe?.stop ?? null} showHpe={showHpe}
            rejectionSignals={rejectionSignals} showRejection={showRejection} forecasts={forecasts} historicalForecasts={historicalForecasts} showForecast={showForecast} agreement={agreement} showAgreement={showAgreementSnake} />
        </section>

        <aside className="side">
          <h2>Detections &amp; Strategy Lab</h2>
          {agreement && <section className="forecast-summary agreement-summary"><h3>Agreement Intelligence · {agreement.timeframe}</h3><p className="hint">Independent evidence consensus. This is not a win probability.</p><div className="forecast-line"><strong>{agreement.direction ?? 'NO DIRECTION'}</strong><strong>{agreement.agreement ?? '—'}% agreement</strong></div><div className="forecast-line"><span>{agreement.state}</span><span>{agreement.available}/{agreement.total} contributors · {agreement.breadth}% breadth</span></div><small>Bullish weight {agreement.bullishWeight.toFixed(1)} · Bearish weight {agreement.bearishWeight.toFixed(1)}</small><ul className="list">{agreement.contributors.map(c => <li key={c.id}><span>{c.label}</span><small>{c.status} · {c.direction ?? '—'} · {c.detail}</small></li>)}</ul></section>}
          <section className="forecast-summary"><h3>Predictive Snake Forecasts</h3><p className="hint">Closed-candle research forecasts only. Confidence is a heuristic score, not a probability or guarantee. Solid = main path; dashed = alternative path.</p>
            {forecasts.length === 0 ? <p className="none">Run SCAN with at least 12 closed candles to calculate forecasts.</p> : forecasts.map(bundle => <div className="forecast-card" key={bundle.engine} style={{ ['--c' as string]: bundle.color }}>
              <b>{bundle.name}</b>
              <div className="forecast-line"><span>Main: {bundle.main.side}</span><strong>{bundle.main.confidence}/100</strong></div>
              <small>{bundle.main.rationale}</small>
              <div className="forecast-line"><span>Alternative: {bundle.alternative.side}</span><strong>{bundle.alternative.confidence}/100</strong></div>
              <small>Main entry reference {fmtPrice(bundle.main.entry)} · SL {fmtPrice(bundle.main.stop)} · TP1 {fmtPrice(bundle.main.target1)} · TP2 {fmtPrice(bundle.main.target2)} · TP3 {fmtPrice(bundle.main.target3)}</small>
              <small>Alternative entry reference {fmtPrice(bundle.alternative.entry)} · SL {fmtPrice(bundle.alternative.stop)} · TP1 {fmtPrice(bundle.alternative.target1)} · TP2 {fmtPrice(bundle.alternative.target2)} · TP3 {fmtPrice(bundle.alternative.target3)}</small>
            </div>)}
          </section>
          <section className="strategy-summary"><h3>Rejection strategy comparison</h3><p className="hint">Signals are research observations from this scan, not orders or proof of profitability. All modules use the same candles and independent rules.</p>{REJECTION_STRATEGIES.map(st => { const n = rejectionSignals.filter(x => x.strategy === st.id).length; return <div className="count" key={st.id} style={{ ['--c' as string]: st.color }}><i />{st.name}<span>{scan ? n : '–'}</span></div>; })}<details><summary>Shared calculation method</summary><p className="hint">Entry = signal candle close. Stop = signal candle wick plus/minus 0.1 ATR(14). Targets = 1R, 2R and 3R. This common measurement makes strategy comparison consistent; it is a research convention, not a live-trading recommendation.</p></details></section>
          {ENGINES.map((e) => (
            <div key={e} className="count" style={{ ['--c' as string]: ENGINE_COLOR[e] }}>
              <i />{ENGINE_LABEL[e]}<span>{scan ? count(e) : '–'}</span>
            </div>
          ))}
          <h3>Rejection signals</h3><ul className="list">{rejectionSignals.filter(x => showRejection[x.strategy]).map(sig => <li key={sig.id}><div className="rejection-row" style={{ ['--c' as string]: REJECTION_STRATEGIES.find(x => x.id === sig.strategy)!.color }}><b>{sig.strategyName}</b><span>{sig.side === 'low' ? 'Bullish' : 'Bearish'} · {fmtPrice(sig.level)}</span><small>{fmtTime(candles[sig.signalIndex].t)} · Entry {fmtPrice(sig.entry)} · SL {fmtPrice(sig.stop)}</small><small>TP1 {fmtPrice(sig.target1)} · TP2 {fmtPrice(sig.target2)} · TP3 {fmtPrice(sig.target3)}</small><small>{sig.note}</small></div></li>)}</ul>
          <ul className="list">
            {listed.map((d) => (
              <li key={d.id}>
                <button className={d.id === selectedId ? 'sel' : ''} onClick={() => setSelectedId(d.id === selectedId ? null : d.id)} style={{ ['--c' as string]: d.kind === 'SWEEP' ? SWEEP_COLOR : ENGINE_COLOR[d.engine] }}>
                  <span className="chip">{d.kind}</span>
                  <span>{d.side === 'high' ? 'High' : 'Low'} {fmtPrice(d.level)}</span>
                  <small>{fmtTime(candles[d.markerIdx].t)}</small>
                </button>
              </li>
            ))}
            {scan && listed.length === 0 && <li className="none">Nothing to show for the engines that are on.</li>}
          </ul>
          {selected && (
            <div className="evidence">
              <h3>Evidence</h3>
              <p><b>{ENGINE_LABEL[selected.engine]}</b> · {selected.kind} · level {fmtPrice(selected.level)}</p>
              <p className="rule">{selected.evidence.rule}</p>
              {selected.evidence.note && <p className="rule">{selected.evidence.note}</p>}
              <table>
                <thead><tr><th>Candle</th><th>Time</th><th>Price</th><th>ATR</th></tr></thead>
                <tbody>{selected.evidence.pivots.map((p) => <tr key={p.idx}><td>{p.idx}</td><td>{fmtTime(p.t)}</td><td>{fmtPrice(p.price)}</td><td>{p.atr === null ? 'n/a' : fmtPrice(p.atr)}</td></tr>)}</tbody>
              </table>
              {selected.evidence.matches.map((m) => (
                <p key={m.idx} className="rule">Match {m.idx} vs {m.comparedToIdx}: difference {fmtPrice(m.diff)} ≤ tolerance {fmtPrice(m.tolerance)}{m.pctTerm !== null ? ` (% term ${fmtPrice(m.pctTerm)}, ATR term ${fmtPrice(m.atrTerm)})` : ''}{m.maxGap !== null ? `, gap ≤ ${m.maxGap} candles` : ''}</p>
              ))}
              <details><summary>Candles used ({selected.evidence.candles.length})</summary>
                <table><thead><tr><th>#</th><th>O</th><th>H</th><th>L</th><th>C</th></tr></thead>
                  <tbody>{selected.evidence.candles.map((c) => <tr key={c.idx}><td>{c.idx}</td><td>{fmtPrice(c.o)}</td><td>{fmtPrice(c.h)}</td><td>{fmtPrice(c.l)}</td><td>{fmtPrice(c.c)}</td></tr>)}</tbody></table>
              </details>
              <details><summary>Parameters used</summary><pre>{JSON.stringify(selected.evidence.params, null, 1)}</pre></details>
            </div>
          )}
        </aside>
      </main>}

      <footer className="status">
        {scan ? (
          <>Scan #{scan.id} · {PROVIDER_NAMES[scan.provider]}{scan.authenticated ? ' (key)' : ''} · {scan.poolLabel} {short(scan.poolAddress)} · {scan.timeframe} · {scan.candleCount} closed candles · series {scan.seriesHash.slice(0, 12)} · {fmtTime(Date.parse(scan.createdAt) / 1000)}</>
        ) : 'No scan yet. Scanning is manual; there is no background polling.'}
      </footer>

      {showLpeRecord && <LpeRecord onClose={() => setShowLpeRecord(false)} />}
      {showHpeRecord && <LpeRecord engine="HPE" onClose={() => setShowHpeRecord(false)} />}
      {showStudy && <HpeStudy settings={settings} onClose={() => setShowStudy(false)} onDone={() => setHpeNote('study ready: press SCAN')} />}
      {showSettings && <SettingsModal settings={settings} onChange={setSettings} onClose={() => setShowSettings(false)} />}
      {history && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="Scan history">
          <div className="sheet">
            <header><h2>Saved scan &amp; prediction history</h2><button onClick={() => setHistory(null)}>Close</button></header>
            <p className="hint">Each row is an immutable scan snapshot. Open it to restore its original candles and saved prediction paths; later scans do not overwrite it.</p>{history.length === 0 ? <p className="hint">No saved scans or predictions yet. Each manual SCAN will create a permanent snapshot here.</p> : (
              <table className="hist"><thead><tr><th>#</th><th>When (UTC)</th><th>Input</th><th>TF</th><th>Provider</th><th>HUNTER</th><th>TRADER-MIND</th><th>Forecasts</th><th /></tr></thead>
                <tbody>{history.map((h) => (
                  <tr key={h.id}><td>{h.id}</td><td>{fmtTime(Date.parse(h.created_at) / 1000)}</td><td>{short(h.input)}</td><td>{h.timeframe}</td><td>{PROVIDER_NAMES[h.provider]}</td><td>{h.hunter_count}</td><td>{h.tm_count}</td><td>{h.forecast_count}/3</td>
                    <td className="history-actions"><button onClick={() => loadScan(h.id)}>View prediction</button><button onClick={() => prepareRescan(h)}>Rescan token</button></td></tr>
                ))}</tbody></table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
