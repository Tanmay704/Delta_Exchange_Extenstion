export type Side = 'buy' | 'sell';
export type Env = 'demo' | 'live';

export interface ProductMeta {
  id: number;
  symbol: string;
  tickSize: string;
  /** Underlying amount per contract. P/L per point per contract equals this value (linear products). */
  contractValue: number;
  maxLeverage?: number;
}

export interface OrderInfo {
  id: number;
  clientOrderId?: string;
  state: string; // open | pending | closed | cancelled | ...
  side: Side;
  size: number;
  unfilledSize: number;
  averageFillPrice?: number;
  reduceOnly: boolean;
  stopOrderType?: string;
  stopPrice?: number;
  limitPrice?: number;
  orderType?: string;
  cancellationReason?: string;
  productId?: number;
}

export interface Preset {
  symbol: string;
  /** Risk per entry in USD (display currency conversion happens in the UI). */
  riskAmount: number;
  qtyMode: 'risk' | 'fixed';
  fixedQty: number;
  maxQtyPerEntry: number;
  sl: number; // points, mandatory
  tp: number; // points, 0 = none
  trail: number; // points, 0 = off. Starts after profit >= trail
  mtrail: number; // points, manual trail distance
  leverage: number; // 0 = leave unchanged
}

export type ActionName =
  | 'buy' | 'sell' | 'closeLast' | 'closeFirst' | 'closeAll' | 'reverse'
  | 'manualTrail' | 'manualTrailLatest' | 'config' | 'arm';

export interface Limits {
  dailyMaxLoss: number; // USD, 0 = off
  maxTotalRisk: number; // USD, 0 = off
  maxOpenRows: number; // 0 = off
}

export interface GlobalSettings {
  env: Env;
  currency: 'USD' | 'INR';
  usdInr: number;
  pnlUnit: 'points' | 'money';
  stepTicks: number;
  maxTickAgeMs: number;
  keys: Record<ActionName, string>;
  limits: Limits;
}

export type RowState =
  | 'sending' | 'protecting' | 'protected' | 'protection_failed'
  | 'closing' | 'closed' | 'unknown' | 'rejected';

export type CloseReason = 'manual' | 'sl' | 'tp' | 'close_all' | 'reverse' | 'external';

export interface LevelOrder {
  orderId?: number;
  clientOrderId: string;
  price: number;
  /** Price most recently confirmed by the exchange. */
  confirmed?: number;
}

export interface Row {
  id: string;
  seq: number;
  clientOrderId: string;
  productId: number;
  symbol: string;
  side: Side;
  size: number;
  avgPrice?: number;
  state: RowState;
  sl?: LevelOrder;
  tp?: LevelOrder;
  slOk: boolean;
  tpOk: boolean;
  slPoints: number;
  tpPoints: number;
  trailDistance: number;
  trailActive: boolean;
  estRiskUsd: number;
  fillSize?: number;
  fillNotional?: number;
  closeClientOrderId?: string;
  pendingClose?: CloseReason;
  expectCancel?: boolean;
  createdAt: number;
  closedAt?: number;
  exitPrice?: number;
  closeReason?: CloseReason;
  realizedPoints?: number;
  realizedUsd?: number;
  detail?: string;
  timings: { click: number; sent?: number; acked?: number; filled?: number; protected?: number };
}

export interface RiskDay {
  dayKey: string;
  realizedUsd: number;
  realizedPoints: number;
}

export type AlertLevel = 'info' | 'warn' | 'critical';
export interface Alert {
  id: string;
  level: AlertLevel;
  text: string;
  at: number;
  rowId?: string;
  /** Set when the alert is an IP whitelist error. The user must add this address on Delta. */
  clientIp?: string;
}

export interface LogEntry {
  t: number;
  kind: string;
  rowId?: string;
  detail: string;
}

export interface UiState {
  env: Env;
  locked: boolean;
  hasCredentials: boolean;
  armed: boolean;
  publicConnected: boolean;
  privateConnected: boolean;
  symbol: string | null;
  product: ProductMeta | null;
  ltp: number | null;
  bid: number | null;
  ask: number | null;
  tickAgeMs: number | null;
  preset: Preset | null;
  settings: GlobalSettings;
  rows: Row[];
  netSize: number | null;
  bookedUsd: number;
  bookedPoints: number;
  mtmUsd: number;
  mtmPoints: number;
  openRiskUsd: number;
  blockedReason: string | null;
  alerts: Alert[];
  lastTrade?: { click: number; sent?: number; acked?: number; filled?: number; protected?: number; label: string };
  untracked?: { size: number } | null;
  orphanOrders: number;
}
