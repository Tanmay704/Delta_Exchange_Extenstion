import type { Env, GlobalSettings, Preset, Side } from './types';

/** Messages the overlay (content script on Delta pages) may send. Trading actions only. */
export type TradingMsg =
  | { type: 'ENTER'; side: Side; at: number }
  | { type: 'CLOSE_ROW'; rowId: string }
  | { type: 'CLOSE_FIRST' | 'CLOSE_LAST' | 'CLOSE_ALL' | 'REVERSE' | 'RECONCILE' | 'CANCEL_ORPHANS' | 'ADOPT' }
  | { type: 'MANUAL_TRAIL'; latestOnly: boolean }
  | { type: 'EDIT_LEVEL'; rowId: string; kind: 'sl' | 'tp'; direction: 1 | -1 }
  | { type: 'RETRY_PROTECTION'; rowId: string }
  | { type: 'SET_ARMED'; armed: boolean }
  | { type: 'SET_SYMBOL'; symbol: string }
  | { type: 'SAVE_PRESET'; preset: Preset }
  | { type: 'DISMISS_ALERT'; id: string }
  | { type: 'SET_PNL_UNIT'; unit: 'points' | 'money' };

/** Messages only extension pages (Settings, popup) may send. */
export type PrivilegedMsg =
  | { type: 'GET_STATE' }
  | { type: 'SAVE_SETTINGS'; patch: Partial<GlobalSettings> }
  | { type: 'SAVE_CREDENTIALS'; env: Env; apiKey: string; apiSecret: string; passphrase: string }
  | { type: 'UNLOCK'; passphrase: string }
  | { type: 'LOCK' }
  | { type: 'SWITCH_ENV'; env: Env; confirm?: string }
  | { type: 'TEST_CONNECTION' }
  | { type: 'EXPORT_LOG' };

export type Msg = TradingMsg | PrivilegedMsg;

const PRIVILEGED = new Set(['GET_STATE', 'SAVE_SETTINGS', 'SAVE_CREDENTIALS', 'UNLOCK', 'LOCK', 'SWITCH_ENV', 'TEST_CONNECTION', 'EXPORT_LOG']);
export const isPrivileged = (m: Msg): m is PrivilegedMsg => PRIVILEGED.has(m.type);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isNum = (v: unknown, min = -1e12, max = 1e12): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

export function validPreset(p: unknown): p is Preset {
  return (
    isObj(p) && isStr(p.symbol, 40) && isNum(p.riskAmount, 0, 1e7) && (p.qtyMode === 'risk' || p.qtyMode === 'fixed') &&
    isNum(p.fixedQty, 0, 1e7) && isNum(p.maxQtyPerEntry, 0, 1e7) && isNum(p.sl, 0, 1e9) && isNum(p.tp, 0, 1e9) &&
    isNum(p.trail, 0, 1e9) && isNum(p.mtrail, 0, 1e9) && isNum(p.leverage, 0, 1000)
  );
}

/** Runtime check of an incoming message. Returns null for anything malformed. */
export function parseMsg(raw: unknown): Msg | null {
  if (!isObj(raw) || typeof raw.type !== 'string') return null;
  switch (raw.type) {
    case 'ENTER': return (raw.side === 'buy' || raw.side === 'sell') ? { type: 'ENTER', side: raw.side, at: isNum(raw.at) ? raw.at : Date.now() } : null;
    case 'CLOSE_ROW': case 'RETRY_PROTECTION': return isStr(raw.rowId, 64) ? { type: raw.type, rowId: raw.rowId } : null;
    case 'CLOSE_FIRST': case 'CLOSE_LAST': case 'CLOSE_ALL': case 'REVERSE': case 'RECONCILE': case 'CANCEL_ORPHANS': case 'ADOPT':
    case 'GET_STATE': case 'LOCK': case 'TEST_CONNECTION': case 'EXPORT_LOG':
      return { type: raw.type };
    case 'MANUAL_TRAIL': return { type: 'MANUAL_TRAIL', latestOnly: raw.latestOnly === true };
    case 'EDIT_LEVEL':
      return isStr(raw.rowId, 64) && (raw.kind === 'sl' || raw.kind === 'tp') && (raw.direction === 1 || raw.direction === -1)
        ? { type: 'EDIT_LEVEL', rowId: raw.rowId, kind: raw.kind, direction: raw.direction } : null;
    case 'SET_ARMED': return typeof raw.armed === 'boolean' ? { type: 'SET_ARMED', armed: raw.armed } : null;
    case 'SET_SYMBOL': return isStr(raw.symbol, 40) && /^[A-Za-z0-9_.:-]+$/.test(raw.symbol) ? { type: 'SET_SYMBOL', symbol: raw.symbol } : null;
    case 'SAVE_PRESET': return validPreset(raw.preset) ? { type: 'SAVE_PRESET', preset: raw.preset } : null;
    case 'DISMISS_ALERT': return isStr(raw.id, 100) ? { type: 'DISMISS_ALERT', id: raw.id } : null;
    case 'SET_PNL_UNIT': return raw.unit === 'points' || raw.unit === 'money' ? { type: 'SET_PNL_UNIT', unit: raw.unit } : null;
    case 'SAVE_SETTINGS': return isObj(raw.patch) ? { type: 'SAVE_SETTINGS', patch: sanitizeSettingsPatch(raw.patch) } : null;
    case 'SAVE_CREDENTIALS':
      return (raw.env === 'demo' || raw.env === 'live') && isStr(raw.apiKey, 200) && isStr(raw.apiSecret, 400) && isStr(raw.passphrase, 200)
        ? { type: 'SAVE_CREDENTIALS', env: raw.env, apiKey: raw.apiKey.trim(), apiSecret: raw.apiSecret.trim(), passphrase: raw.passphrase } : null;
    case 'UNLOCK': return isStr(raw.passphrase, 200) ? { type: 'UNLOCK', passphrase: raw.passphrase } : null;
    case 'SWITCH_ENV': return (raw.env === 'demo' || raw.env === 'live') ? { type: 'SWITCH_ENV', env: raw.env, confirm: typeof raw.confirm === 'string' ? raw.confirm : undefined } : null;
    default: return null;
  }
}

/** Keep only known, well-typed settings fields. */
export function sanitizeSettingsPatch(p: Record<string, unknown>): Partial<GlobalSettings> {
  const out: Partial<GlobalSettings> = {};
  if (p.currency === 'USD' || p.currency === 'INR') out.currency = p.currency;
  if (isNum(p.usdInr, 1, 1000)) out.usdInr = p.usdInr;
  if (p.pnlUnit === 'points' || p.pnlUnit === 'money') out.pnlUnit = p.pnlUnit;
  if (isNum(p.stepTicks, 1, 1000)) out.stepTicks = Math.floor(p.stepTicks);
  if (isNum(p.maxTickAgeMs, 500, 30000)) out.maxTickAgeMs = p.maxTickAgeMs;
  if (isObj(p.limits)) {
    const l = p.limits;
    out.limits = {
      dailyMaxLoss: isNum(l.dailyMaxLoss, 0, 1e9) ? l.dailyMaxLoss : 0,
      maxTotalRisk: isNum(l.maxTotalRisk, 0, 1e9) ? l.maxTotalRisk : 0,
      maxOpenRows: isNum(l.maxOpenRows, 0, 1000) ? Math.floor(l.maxOpenRows) : 0,
    };
  }
  if (isObj(p.keys)) {
    const keys: Record<string, string> = {};
    for (const [k, v] of Object.entries(p.keys)) if (isStr(v, 20)) keys[k] = v;
    out.keys = keys as GlobalSettings['keys'];
  }
  return out;
}
