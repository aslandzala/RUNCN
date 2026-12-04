// Compute VWAP from FIO's last-30-day daily candles in the content script
// (isolated world). The content script has host_permissions for api.fnar.net,
// so it can fetch without CORS, and it runs on every page load — unlike an
// MV3 service worker, which Edge may keep dormant indefinitely.
//
// Results are cached in chrome.storage.local and injected into the page by
// refined-prun-startup.ts. A failed fetch keeps the previous cache.

const CACHE_KEY = 'rp-vwap-cache';
const WINDOW_DAYS = 30;
const MAX_AGE_MS = 6 * 60 * 60_000;

export interface VwapEntry {
  ExchangeCode: string;
  MaterialTicker: string;
  VWAP7D: number | null;
  Traded7D: number | null;
  VWAP30D: number | null;
  Traded30D: number | null;
}

export interface VwapCache {
  timestamp: number;
  entries: VwapEntry[];
}

interface DailyCandle {
  Interval: string;
  Date: string;
  Volume: number;
  Traded: number;
}

interface MarketData {
  ExchangeCode: string;
  MaterialTicker: string;
  Entries: DailyCandle[];
}

function vwap(candles: DailyCandle[], days: number, now: number) {
  const from = now - days * 86_400_000;
  let volume = 0;
  let traded = 0;
  for (const candle of candles) {
    const time = Date.parse(candle.Date);
    if (!Number.isFinite(time) || time < from || time > now) {
      continue;
    }
    volume += candle.Volume;
    traded += candle.Traded;
  }
  return {
    vwap: traded > 0 ? volume / traded : null,
    traded: traded > 0 ? traded : null,
  };
}

export async function readVwapCache(): Promise<VwapCache | undefined> {
  try {
    const stored = await chrome.storage.local.get(CACHE_KEY);
    return stored[CACHE_KEY] as VwapCache | undefined;
  } catch {
    return undefined;
  }
}

/** Refresh the cache if it is missing or older than MAX_AGE_MS. */
export async function ensureVwapCache(): Promise<VwapCache | undefined> {
  const existing = await readVwapCache();
  if (existing !== undefined && Date.now() - existing.timestamp < MAX_AGE_MS) {
    return existing;
  }

  try {
    const now = Date.now();
    const from = now - WINDOW_DAYS * 86_400_000;
    const url = `https://api.fnar.net/cx/cxpc?from_time=${from}&interval=DAY_ONE`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const markets = (await response.json()) as MarketData[];
    const entries: VwapEntry[] = [];
    for (const market of markets) {
      const candles = market.Entries?.filter(x => x.Interval === 'DAY_ONE') ?? [];
      const short = vwap(candles, 7, now);
      const long = vwap(candles, WINDOW_DAYS, now);
      entries.push({
        ExchangeCode: market.ExchangeCode,
        MaterialTicker: market.MaterialTicker,
        VWAP7D: short.vwap,
        Traded7D: short.traded,
        VWAP30D: long.vwap,
        Traded30D: long.traded,
      });
    }
    const cache: VwapCache = { timestamp: now, entries };
    await chrome.storage.local.set({ [CACHE_KEY]: cache });
    return cache;
  } catch (error) {
    console.warn('refined-prun: Failed to refresh VWAP:', error);
    return existing;
  }
}
