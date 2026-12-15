import { useEffect, useState } from 'react';
import { invoke, isDesktopPlatform } from '../platform/invoke';
import { HUNTER_DEFAULTS, type HunterParams } from '../engines/hunter';
import { TRADER_MIND_DEFAULTS, type TraderMindParams } from '../engines/tradermind';
import { PROVIDER_NAMES, testConnection, type ProviderId } from '../providers';
import type { Settings } from '../settings';

const HINT: Record<ProviderId, string> = {
  dexpaprika: 'Optional. The free tier needs no key; a key raises limits and can extend OHLCV history.',
  geckoterminal: 'Optional. Public access works without a key (rate limited). A key here is treated as a CoinGecko Pro API key.',
};

function CredentialRow({ provider }: { provider: ProviderId }) {
  const [stored, setStored] = useState(false);
  const [secret, setSecret] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => invoke<boolean>('has_credential', { provider }).then(setStored).catch(() => setStored(false));
  useEffect(() => { refresh(); }, [provider]);

  const save = async () => {
    try { await invoke('set_credential', { provider, secret }); setSecret(''); setMsg({ ok: true, text: 'Saved to Windows Credential Manager.' }); refresh(); }
    catch (e) { setMsg({ ok: false, text: String(e) }); }
  };
  const remove = async () => { await invoke('delete_credential', { provider }); setMsg({ ok: true, text: 'Credential removed.' }); refresh(); };
  const test = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await testConnection(provider);
      setMsg(r.status >= 200 && r.status < 300
        ? { ok: true, text: `Connected in ${r.ms} ms (${r.authenticated ? 'with stored key' : 'no key'}).` }
        : { ok: false, text: `Failed: HTTP ${r.status}. ${r.body.slice(0, 160)}` });
    } catch (e) { setMsg({ ok: false, text: String(e) }); }
    setBusy(false);
  };

  return (
    <div className="cred">
      <div className="credhead"><strong>{PROVIDER_NAMES[provider]}</strong><span className={stored ? 'tag on' : 'tag'}>{stored ? 'Key stored' : 'No key'}</span></div>
      <p className="hint">{HINT[provider]}</p>
      <div className="row">
        <input type="password" autoComplete="off" placeholder="API key (never shown again after saving)" value={secret} onChange={(e) => setSecret(e.target.value)} />
        <button onClick={save} disabled={!secret.trim()}>Save key</button>
        <button onClick={remove} disabled={!stored}>Remove</button>
        <button onClick={test} disabled={busy}>{busy ? 'Testing…' : 'Test connection'}</button>
      </div>
      {msg && <p className={msg.ok ? 'ok' : 'err'}>{msg.text}</p>}
    </div>
  );
}

function BrowserProviderRow({ provider }: { provider: ProviderId }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const test = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await testConnection(provider);
      setMsg(r.status >= 200 && r.status < 300
        ? { ok: true, text: `Connected in ${r.ms} ms (${r.authenticated ? 'Worker key' : 'public access'}).` }
        : { ok: false, text: `Failed: HTTP ${r.status}. ${r.body.slice(0, 160)}` });
    } catch (e) { setMsg({ ok: false, text: String(e) }); }
    setBusy(false);
  };
  return <div className="cred">
    <div className="credhead"><strong>{PROVIDER_NAMES[provider]}</strong></div>
    <button onClick={test} disabled={busy}>{busy ? 'Testing…' : 'Test connection'}</button>
    {msg && <p className={msg.ok ? 'ok' : 'err'}>{msg.text}</p>}
  </div>;
}

function NumField({ label, value, step, onChange }: { label: string; value: number; step: number; onChange: (v: number) => void }) {
  return <label className="num"><span>{label}</span><input type="number" step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} /></label>;
}

export default function SettingsModal({ settings, onChange, onClose }: { settings: Settings; onChange: (s: Settings) => void; onClose: () => void }) {
  const h = settings.hunter, t = settings.traderMind;
  const setH = (p: Partial<HunterParams>) => onChange({ ...settings, hunter: { ...h, ...p } });
  const setT = (p: Partial<TraderMindParams>) => onChange({ ...settings, traderMind: { ...t, ...p } });
  const modified = JSON.stringify(h) !== JSON.stringify(HUNTER_DEFAULTS) || JSON.stringify(t) !== JSON.stringify(TRADER_MIND_DEFAULTS);
  const providers: ProviderId[] = ['dexpaprika', 'geckoterminal'];

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="sheet">
        <header><h2>Settings</h2><button onClick={onClose}>Close</button></header>

        <section>
          <h3>Candle data provider</h3>
          <p className="hint">Each scan uses exactly one provider, for both the pool lookup and the candles.</p>
          <div className="seg">
            {providers.map((p) => (
              <button key={p} className={settings.provider === p ? 'active' : ''} onClick={() => onChange({ ...settings, provider: p })}>{PROVIDER_NAMES[p]}</button>
            ))}
          </div>
          <NumField label="Candles requested per scan" value={settings.candleCount} step={50} onChange={(v) => onChange({ ...settings, candleCount: Math.max(60, Math.min(1000, Math.round(v))) })} />
        </section>

        <section>
          <h3>Credentials</h3>
          {isDesktopPlatform() ? <>
            <p className="hint">Keys are held by Windows Credential Manager and used only by the app's backend. They are never written to the history database or to settings files.</p>
            {providers.map((p) => <CredentialRow key={p} provider={p} />)}
          </> : <>
            <p className="hint">In the browser version, provider keys are not stored on this device by the app. Optional keys must be configured as private Cloudflare Pages environment secrets. Public provider access can be tested below.</p>
            {providers.map((p) => <BrowserProviderRow key={p} provider={p} />)}
          </>}
        </section>

        <section>
          <h3>Engine parameters {modified && <span className="tag warn">Modified</span>}</h3>
          <p className="hint">Defaults are the approved rules. Changing a value changes that engine's detection rules, and every scan records the values it ran with.</p>
          <div className="enginegrid">
            <div>
              <h4 className="hun">HUNTER ENGINE</h4>
              <NumField label="Candles left" value={h.left} step={1} onChange={(v) => setH({ left: Math.max(1, Math.round(v)) })} />
              <NumField label="Candles right (must be closed)" value={h.right} step={1} onChange={(v) => setH({ right: Math.max(1, Math.round(v)) })} />
              <NumField label="Tolerance, % of price" value={+(h.pct * 100).toFixed(4)} step={0.05} onChange={(v) => setH({ pct: Math.max(0, v) / 100 })} />
              <NumField label="Tolerance, ATR multiple" value={h.atrMult} step={0.05} onChange={(v) => setH({ atrMult: Math.max(0, v) })} />
              <NumField label="ATR period" value={h.atrPeriod} step={1} onChange={(v) => setH({ atrPeriod: Math.max(2, Math.round(v)) })} />
              <button onClick={() => onChange({ ...settings, hunter: HUNTER_DEFAULTS })}>Restore approved defaults</button>
            </div>
            <div>
              <h4 className="tm">TRADER-MIND ENGINE</h4>
              <NumField label="Candles left" value={t.left} step={1} onChange={(v) => setT({ left: Math.max(1, Math.round(v)) })} />
              <NumField label="Candles right" value={t.right} step={1} onChange={(v) => setT({ right: Math.max(1, Math.round(v)) })} />
              <NumField label="Grouping, ATR multiple" value={t.atrMult} step={0.05} onChange={(v) => setT({ atrMult: Math.max(0, v) })} />
              <NumField label="Max candles between matches" value={t.maxGap} step={1} onChange={(v) => setT({ maxGap: Math.max(1, Math.round(v)) })} />
              <NumField label="ATR period" value={t.atrPeriod} step={1} onChange={(v) => setT({ atrPeriod: Math.max(2, Math.round(v)) })} />
              <button onClick={() => onChange({ ...settings, traderMind: TRADER_MIND_DEFAULTS })}>Restore approved defaults</button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
