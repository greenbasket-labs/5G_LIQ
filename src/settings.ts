import { HUNTER_DEFAULTS, type HunterParams } from './engines/hunter';
import { TRADER_MIND_DEFAULTS, type TraderMindParams } from './engines/tradermind';
import type { AddressType, ProviderId } from './providers';
import type { Timeframe } from './series';

export interface Settings {
  provider: ProviderId; candleCount: number; address: string; addressType: AddressType; timeframe: Timeframe;
  hunter: HunterParams; traderMind: TraderMindParams;
}
export const DEFAULT_SETTINGS: Settings = {
  provider: 'dexpaprika', candleCount: 300, address: '', addressType: 'token', timeframe: '15M',
  hunter: HUNTER_DEFAULTS, traderMind: TRADER_MIND_DEFAULTS,
};
const KEY = 'sld.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { ...DEFAULT_SETTINGS, ...raw, hunter: { ...HUNTER_DEFAULTS, ...raw.hunter }, traderMind: { ...TRADER_MIND_DEFAULTS, ...raw.traderMind } };
  } catch { return DEFAULT_SETTINGS; }
}
export function saveSettings(s: Settings) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ } }

export const fmtPrice = (p: number) => (p >= 1 ? p.toFixed(4) : p.toFixed(Math.min(12, Math.max(4, Math.ceil(-Math.log10(p)) + 4))));
export const fmtTime = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
