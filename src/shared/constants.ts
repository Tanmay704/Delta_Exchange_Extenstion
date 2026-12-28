export const DEFAULT_REST_URL = 'https://cdn-ind.testnet.deltaex.org';
export const DEFAULT_WS_URL = 'wss://socket-ind.testnet.deltaex.org';
export const DEFAULT_PUBLIC_WS_URL = 'wss://socket-ind-pub.testnet.deltaex.org';
export const DEFAULT_PRODUCT_SYMBOL = 'BTCUSD';

export const STORAGE_KEYS = {
  CREDENTIALS: 'delta_credentials',
  SETTINGS: 'scalper_settings',
  LEDGER: 'trade_ledger',
  PROCESSED_FILLS: 'processed_fill_ids',
  ENTRY_INTENT: 'delta_scalper_entry_intent',
  SETTINGS_MIGRATION_041: 'delta_scalper_settings_migration_041',
} as const;

export const DEFAULT_RISK_SETTINGS = {
  productSymbol: DEFAULT_PRODUCT_SYMBOL,
  autoProtect: false,
  manualOverride: false,
  stopLossDistance: 0,
  takeProfitDistance: 0,
  trailingDistance: 10,
  triggerMethod: 'last_traded_price' as const,
  leverage: 0,
  defaultQuantity: 0,
};
