import { fmtPrice } from '../settings';
import type { Prediction } from '../lpe/lpe';

const CLS: Record<string, string> = { VALID: 'valid', INVALIDATED: 'bad', 'TARGET REACHED': 'good', EXPIRED: 'exp' };

interface Props {
  prediction: Prediction | null; onRecord: () => void;
  label?: string; color?: string; top?: number; note?: string; onStudy?: () => void;
}

/** Shows only: direction, target, stop, status. Used for both LPE and HPE (HPE adds a Study button). */
export default function LpeBadge({ prediction, onRecord, label = 'LPE', color = '#1F5FD6', top = 60, note = 'no setup', onStudy }: Props) {
  return (
    <div className="lpe" style={{ top, borderColor: color }} aria-label={label}>
      <b style={{ color }}>{label}</b>
      {prediction ? (
        <>
          <span className={prediction.direction === 'BULLISH' ? 'dir up' : 'dir dn'}>{prediction.direction === 'BULLISH' ? '▲ BULLISH' : '▼ BEARISH'}</span>
          <span>Target <b>{fmtPrice(prediction.target)}</b></span>
          <span>Stop <b>{fmtPrice(prediction.stop)}</b></span>
          <span className={`stat ${CLS[prediction.status]}`}>{prediction.status}</span>
        </>
      ) : <span className="muted">{note}</span>}
      {onStudy && <button onClick={onStudy}>Study</button>}
      <button onClick={onRecord}>Record</button>
    </div>
  );
}
