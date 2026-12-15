import { invoke as nativeInvoke } from '@tauri-apps/api/core';

type Args = Record<string, unknown>;
type Fetched = { status: number; ms: number; authenticated: boolean; body: string };

export const isDesktopPlatform = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const DB_NAME = 'sld-browser-history';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('scans')) db.createObjectStore('scans', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('predictions')) db.createObjectStore('predictions', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('studies')) db.createObjectStore('studies', { keyPath: 'id', autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open browser history storage.'));
  });
}

async function withStore<T = any>(name: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<any>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const req = run(tx.objectStore(name));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Browser history operation failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('Browser history transaction was aborted.'));
    tx.oncomplete = () => db.close();
  });
}

const parseRecord = (record: unknown) => {
  if (typeof record !== 'string') throw new Error('Expected a JSON record.');
  return JSON.parse(record) as Record<string, any>;
};
const all = (store: string) => withStore<any[]>(store, 'readonly', s => s.getAll());

async function browserProviderGet(provider: string, path: string): Promise<Fetched> {
  if (provider !== 'dexpaprika' && provider !== 'geckoterminal') throw new Error('Unknown provider.');
  if (!path.startsWith('/networks') || path.includes('..') || path.includes('://') || path.includes('\\')) throw new Error('Blocked request path.');
  const url = new URL('/api/provider', window.location.origin);
  url.searchParams.set('provider', provider);
  url.searchParams.set('path', path);
  const started = performance.now();
  const response = await fetch(url, { method: 'GET', headers: { Accept: 'application/json' } });
  const body = await response.text();
  return { status: response.status, ms: Math.round(performance.now() - started), authenticated: response.headers.get('x-provider-authenticated') === 'true', body };
}

async function browserInvoke<T>(command: string, args: Args): Promise<T> {
  switch (command) {
    case 'provider_get':
      return browserProviderGet(String(args.provider), String(args.path)) as T;
    case 'has_credential':
      return false as T;
    case 'set_credential':
    case 'delete_credential':
      throw new Error('Browser keys are not stored in this app. Configure provider keys as private Worker secrets instead.');
    case 'save_scan': {
      const record = parseRecord(args.record);
      const id = await withStore<number>('scans', 'readwrite', s => s.add(record));
      return id as T;
    }
    case 'list_scans': {
      const rows = await all('scans');
      return rows.sort((a, b) => b.id - a.id).map(r => ({
        id: r.id, created_at: r.createdAt, provider: r.provider, input: r.input, pool_address: r.poolAddress,
        timeframe: r.timeframe, candle_count: r.candleCount, hunter_count: r.hunterCount, tm_count: r.tmCount,
        address_type: r.addressType ?? 'token', forecast_count: Array.isArray(r.forecasts) ? r.forecasts.length : 0,
      })) as T;
    }
    case 'load_scan': {
      const row = await withStore<any>('scans', 'readonly', s => s.get(Number(args.id)));
      if (!row) throw new Error('Scan not found.');
      return JSON.stringify(row) as T;
    }
    case 'list_token_forecasts': {
      const rows = await all('scans');
      return rows.filter(r => String(r.input).toLowerCase() === String(args.input).trim().toLowerCase() && r.timeframe === args.timeframe)
        .sort((a, b) => a.id - b.id).map(r => ({
          scanId: r.id, createdAt: r.createdAt, forecasts: r.forecasts ?? [], agreement: r.agreement ?? null,
          detections: r.detections ?? [], candles: r.candles ?? [], lpeSnapshot: r.lpeSnapshot ?? null,
          hpeSnapshot: r.hpeSnapshot ?? null, lpePathSnapshot: r.lpePathSnapshot ?? null, hpePathSnapshot: r.hpePathSnapshot ?? null,
        })) as T;
    }
    case 'lpe_save': {
      const record = parseRecord(args.record);
      const db = await openDb();
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('predictions', 'readwrite');
        const store = tx.objectStore('predictions');
        const req = store.add(record);
        req.onsuccess = () => { record.id = Number(req.result); store.put(record); };
        req.onerror = () => reject(req.error ?? new Error('Could not save prediction.'));
        tx.oncomplete = () => { db.close(); resolve(record.id as T); };
        tx.onerror = () => reject(tx.error ?? new Error('Could not save prediction.'));
        tx.onabort = () => reject(tx.error ?? new Error('Prediction save was aborted.'));
      });
    }
    case 'lpe_update': {
      const record = parseRecord(args.record);
      record.id = Number(args.id);
      await withStore<IDBValidKey>('predictions', 'readwrite', s => s.put(record));
      return undefined as T;
    }
    case 'lpe_find_open': {
      const rows = await all('predictions');
      return rows.filter(p => p.pool === args.poolAddress && p.timeframe === args.timeframe && p.status === 'VALID')
        .sort((a, b) => b.id - a.id) as T;
    }
    case 'lpe_get': {
      const row = await withStore<any>('predictions', 'readonly', s => s.get(Number(args.id)));
      if (!row) throw new Error('Prediction not found.');
      return row as T;
    }
    case 'lpe_list':
      return (await all('predictions')).sort((a, b) => b.id - a.id).slice(0, 2000) as T;
    case 'hpe_save_study': {
      const record = parseRecord(args.record);
      const db = await openDb();
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('studies', 'readwrite');
        const store = tx.objectStore('studies');
        const req = store.add(record);
        req.onsuccess = () => { record.id = Number(req.result); store.put(record); };
        req.onerror = () => reject(req.error ?? new Error('Could not save HPE study.'));
        tx.oncomplete = () => { db.close(); resolve(record.id as T); };
        tx.onerror = () => reject(tx.error ?? new Error('Could not save HPE study.'));
        tx.onabort = () => reject(tx.error ?? new Error('HPE study save was aborted.'));
      });
    }
    case 'hpe_latest_study': {
      const rows = await all('studies');
      return (rows.filter(r => r.timeframe === args.timeframe).sort((a, b) => b.id - a.id)[0] ?? null) as T;
    }
    default:
      throw new Error(`Unsupported browser command: ${command}`);
  }
}

/** Uses the original Tauri commands on desktop and browser-native storage/proxy adapters on the web. */
export function invoke<T>(command: string, args: Args = {}): Promise<T> {
  return isDesktopPlatform() ? nativeInvoke<T>(command, args) : browserInvoke<T>(command, args);
}
