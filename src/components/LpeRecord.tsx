import { useEffect, useState } from 'react';
import { accuracy, type Prediction } from '../lpe/lpe';
import { listPredictions } from '../lpe/store';
import { fmtPrice, fmtTime } from '../settings';

export default function LpeRecord({ onClose, engine = 'LPE' }: { onClose: () => void; engine?: 'LPE' | 'HPE' }) {
  const [rows, setRows] = useState<Prediction[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { listPredictions().then((all) => setRows(all.filter((p) => (p.engine ?? 'LPE') === engine))).catch((e) => setErr(String(e))); }, [engine]);
  const a = rows ? accuracy(rows) : null;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`${engine} prediction record`}>
      <div className="sheet">
        <header><h2>{engine} prediction record</h2><button onClick={onClose}>Close</button></header>
        {err && <p className="err">{err}</p>}
        {a && (
          <p className="hint">
            {a.total} predictions · open {a.open} · target reached {a.target} · invalidated {a.invalidated} · expired {a.expired} ·
            {' '}<b>hit rate {a.hitRate === null ? 'n/a' : `${(a.hitRate * 100).toFixed(1)}%`}</b> (target reached ÷ all closed predictions)
          </p>
        )}
        {rows && rows.length === 0 && <p className="hint">No predictions yet. One is recorded when a SCAN finds a setup.</p>}
        {rows && rows.length > 0 && (
          <table className="hist">
            <thead><tr><th>#</th><th>Created (UTC)</th><th>TF</th><th>Direction</th><th>Entry</th><th>Target</th><th>Stop</th><th>Status</th>{engine === 'HPE' && <th>Prob.</th>}<th>Bars</th><th>Resolved (UTC)</th></tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id}><td>{p.id}</td><td>{fmtTime(p.createdT)}</td><td>{p.timeframe}</td><td>{p.direction}</td><td>{fmtPrice(p.entryPrice)}</td>
                <td>{fmtPrice(p.target)}</td><td>{fmtPrice(p.stop)}</td><td>{p.status}</td>{engine === 'HPE' && <td>{p.hpe ? `${(p.hpe.probability * 100).toFixed(0)}% / ${p.hpe.horizonHours}h` : '–'}</td>}<td>{p.barsElapsed}</td><td>{p.resolvedT ? fmtTime(p.resolvedT) : '–'}</td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}
