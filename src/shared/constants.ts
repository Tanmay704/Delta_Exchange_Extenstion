import type { ActionName, Env, GlobalSettings, Preset } from './types';

export interface EnvEndpoints {
  rest: string;
  privateWs: string;
  publicWs: string;
}

export const ENDPOINTS: Record<Env, EnvEndpoints> = {
  demo: {
    rest: 'https://cdn-ind.testnet.deltaex.org',
    privateWs: 'wss://socket-ind.testnet.deltaex.org',
    publicWs: 'wss://socket-ind-pub.testnet.deltaex.org',
  },
  live: {
    rest: 'https://api.india.delta.exchange',
    privateWs: 'wss://socket.india.delta.exchange',
    publicWs: 'wss://public-socket.india.delta.exchange',
  },
};

export const STORAGE = {
  VAULT: 'ocs.vault',
  SETTINGS: 'ocs.settings',
  PRESETS: 'ocs.presets',
  ROWS: 'ocs.rows',
  RISK_DAY: 'ocs.riskDay',
  LOG: 'ocs.log',
  SESSION_CREDS: 'ocs.sessionCreds',
  ACTIVE_SYMBOL: 'ocs.activeSymbol',
} as const;

export const DEFAULT_KEYS: Record<ActionName, string> = {
  buy: 'ArrowUp',
  sell: 'ArrowDown',
  closeLast: 'x',
  closeFirst: 'Shift+X',
  closeAll: 'c',
  reverse: 'r',
  manualTrail: 't',
  manualTrailLatest: 'Shift+T',
  config: 'a',
  arm: ' ',
};

export const DEFAULT_SETTINGS: GlobalSettings = {
  env: 'demo',
  currency: 'USD',
  usdInr: 85,
  pnlUnit: 'points',
  stepTicks: 1,
  maxTickAgeMs: 3000,
  keys: DEFAULT_KEYS,
  limits: { dailyMaxLoss: 0, maxTotalRisk: 0, maxOpenRows: 10 },
};

export function defaultPreset(symbol: string): Preset {
  return {
    symbol,
    riskAmount: 1,
    qtyMode: 'risk',
    fixedQty: 1,
    maxQtyPerEntry: 100,
    sl: 100,
    tp: 200,
    trail: 100,
    mtrail: 50,
    leverage: 0,
  };
}

export const PROTECTION_TIMEOUT_MS = 3000;
export const FILL_WAIT_MS = 6000;
export const MAX_LOG_ENTRIES = 2000;
