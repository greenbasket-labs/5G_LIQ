import { useEffect, useRef, useState } from 'react';
import { BUCKET_LABELS, HORIZON_HOURS, pooledRate, type Study } from '../hpe/hpe';
import { getLatestStudy, runStudy, type StudyProgress } from '../hpe/store';
import { PROVIDER_NAMES } from '../providers';
import { fmtTime, type Settings } from '../settings';

const KEY = 'sld.hpe.tokens';
const parse = (t: string) => [...new Set(t.split(/[\s,;]+/).filter((x) => x.length >= 32 && x.length <= 44 && /^[1-9A-HJ-NP-Za-km-z]+$/.test(x)))];

export default function HpeStudy({ settings, onClose, onDone }: { settings: Settings; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState(() => { try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; } });
  const [running, setRunning] = useState(false);
  const [prog, setProg] = useState<StudyProgress | null>(null);
  const [study, setStudy] = useState<Study | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const signal = useRef({ aborted: false });
  const mints = parse(text);

  useEffect(() => { getLatestStudy(settings.timeframe).then(setStudy).catch(() => setStudy(null)); }, [settings.timeframe]);
  useEffect(() => { try { localStorage.setItem(KEY, text); } catch { /* storage unavailable */ } }, [text]);
  useEffect(() => () => { signal.current.aborted = true; }, []);

  async function run() {
    signal.current = { aborted: false }; setRunning(true); setErr(null);
    try {
      const s = await runStudy(mints, settings.provider, settings.timeframe, Math.min(settings.candleCount, 366), settings.hunter, settings.traderMind, setProg, signal.current);
      if (s.tokensOk > 0) { setStudy(s); onDone(); } else setErr('No token could be studied. ' + (prog?.lastError ?? ''));
    } catch (e) { setErr(String((e as Error)?.message ?? e)); }
    setRunning(false);
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="HPE history study">
      <div className="sheet">
        <header><h2>HPE history study</h2><button onClick={onClose}>Close</button></header>
        <p className="hint">
          Paste 100 or more Solana token mints (any spacing or one per line). Press Run to fetch each token's {settings.timeframe} history from {PROVIDER_NAMES[settings.provider]}
          and measure how often past L/H, EQL/EQH and pool levels were reached within 3, 6, 12 and 24 hours. It runs once, only while this window is open and only when you press Run.
          Results are base rates from your sample, not guarantees.
        </p>
        <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} placeholder="Token mint addresses" />
        <div className="row" style={{ marginTop: 8 }}>
          <button className="scan" onClick={run} disabled={running || mints.length === 0}>{running ? 'Running…' : `Run study (${mints.length} tokens)`}</button>
          <button onClick={() => { signal.current.aborted = true; }} disabled={!running}>Stop</button>
          {mints.length > 0 && mints.length < 100 && <span className="hint">Fewer than 100 tokens: results will be noisy.</span>}
        </div>
        {prog && <p className="hint">{prog.done}/{prog.total} tokens · ok {prog.ok} · failed {prog.failed} · {prog.samples.toLocaleString()} samples{running ? ` · ${prog.current.slice(0, 8)}…` : ''}{prog.lastError ? ` · last error: ${prog.lastError}` : ''}</p>}
        {err && <p className="err">{err}</p>}
        {study && (
          <section>
            <h3>Latest {study.timeframe} study</h3>
            <p className="hint">#{study.id} · {fmtTime(Date.parse(study.createdAt) / 1000)} · {study.provider} · {study.tokensOk} tokens ok, {study.tokensFailed} failed · {study.samples.toLocaleString()} samples</p>
            <table>
              <thead><tr><th>Level reached within</th>{HORIZON_HOURS.map((h) => <th key={h}>{h}h</th>)}</tr></thead>
              <tbody>
                <tr><td>All levels (pooled)</td>{HORIZON_HOURS.map((h) => { const r = pooledRate(study, h); return <td key={h}>{r.rate === null ? '–' : `${(r.rate * 100).toFixed(0)}% (${r.n.toLocaleString()})`}</td>; })}</tr>
                {BUCKET_LABELS.map((label, b) => (
                  <tr key={label}><td>{label} ATR away</td>{HORIZON_HOURS.map((h) => {
                    const cs = study.cells.filter((c) => c.bucket === b && c.hours === h);
                    const n = cs.reduce((a, c) => a + c.n, 0), hit = cs.reduce((a, c) => a + c.hit, 0);
                    return <td key={h}>{n ? `${((hit / n) * 100).toFixed(0)}% (${n.toLocaleString()})` : '–'}</td>;
                  })}</tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </div>
    </div>
  );
}
