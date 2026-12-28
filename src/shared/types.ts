export type OrderSide = 'buy' | 'sell';
export type OrderType = 'limit_order' | 'market_order';

export interface ApiCredentials {
  apiKey: string;
  apiSecret: string;
  baseUrl: string;
  wsUrl: string;
}

export interface RiskSettings {
  productSymbol: string;
  autoProtect: boolean;
  manualOverride: boolean;
  stopLossDistance: number;
  takeProfitDistance: number;
  trailingDistance: number;
  triggerMethod: 'mark_price' | 'last_traded_price' | 'spot_price';
  leverage: number;
  defaultQuantity: number;
}

export interface DeltaProduct {
  id: number;
  symbol: string;
  tick_size: string;
  contract_value?: string;
  product_specs?: Record<string, unknown>;
  max_leverage?: number;
  state?: string;
}

export interface DeltaPosition {
  product_id: number;
  product_symbol?: string;
  size: number;
  entry_price: string | number;
  mark_price?: string | number;
  unrealized_pnl?: string | number;
}

export interface EntryIntent {
  id: string;
  clientOrderId: string;
  side: OrderSide;
  productId?: number;
  createdAt: number;
  phase: 'preparing' | 'submitted' | 'filled' | 'protection_failed' | 'unknown';
  detail?: string;
}

export interface DeltaOrder {
  id: number;
  product_id: number;
  product_symbol?: string;
  state?: string;
  bracket_order?: boolean;
  bracket_stop_loss_price?: string | null;
  bracket_take_profit_price?: string | null;
  bracket_trail_amount?: string | null;
  stop_order_type?: string;
  reduce_only?: boolean | string;
  client_order_id?: string;
  side?: OrderSide;
  size?: number;
  order_type?: string;
  stop_price?: string | null;
  trail_amount?: string | null;
}

export interface DeltaApiEnvelope<T> {
  success: boolean;
  result: T;
  error?: { code?: string; context?: unknown };
  meta?: { after?: string | null; before?: string | null };
}

export interface AccountSnapshot {
  positions: DeltaPosition[];
  orders: DeltaOrder[];
  errors: string[];
}

export type StreamSocket = 'private' | 'public';
export interface DeltaStreamEvent {
  socket: StreamSocket;
  type: string;
  receivedAt: number;
  data: unknown;
}

export interface StreamStatus {
  privateConnected: boolean;
  publicConnected: boolean;
  privateAuthenticated: boolean;
}

export type ExtensionMessage =
  | { type: 'GET_STATUS' | 'PING' }
  | { type: 'CLEAR_ENTRY_LOCK' | 'RECONCILE_SAFETY_STATE' }
  | { type: 'SAVE_CREDENTIALS'; payload: { apiKey: string; apiSecret: string } }
  | { type: 'TEST_CONNECTION' | 'CONNECT_STREAMS' | 'DISCONNECT_STREAMS' | 'SYNC_STATE' | 'GET_POSITION' }
  | { type: 'SAVE_SETTINGS' | 'SAVE_RISK_SETTINGS'; payload: Partial<RiskSettings> }
  | { type: 'SET_LEVERAGE'; payload: { leverage: number } }
  | { type: 'OPEN_POSITION'; payload: { side: OrderSide } }
  | { type: 'SET_PROTECTION'; payload: { stopLossPrice?: number; takeProfitPrice?: number; trailAmount?: number } }
  | { type: 'SET_MANUAL_OVERRIDE'; payload: { enabled: boolean } }
  | { type: 'CLOSE_POSITION' }
  | { type: 'PARTIAL_EXIT'; payload: { percent: number } };

// Kept for compatibility with the original scaffold modules.
export interface Position {
  productId: number;
  productSymbol: string;
  size: number;
  entryPrice: number;
  markPrice?: number;
  unrealizedPnl?: number;
}
export interface OrderRequest {
  productId: number;
  side: OrderSide;
  size: number;
  orderType: OrderType;
  limitPrice?: string;
  clientOrderId?: string;
}
export interface TradeRecord {
  id: string;
  symbol: string;
  side: OrderSide;
  size: number;
  entryPrice: number;
  exitPrice?: number;
  pnl?: number;
  timestamp: number;
}
