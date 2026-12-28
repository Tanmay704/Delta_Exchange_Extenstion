import {
  DEFAULT_PRODUCT_SYMBOL,
  DEFAULT_REST_URL,
  DEFAULT_WS_URL,
  DEFAULT_RISK_SETTINGS,
  STORAGE_KEYS,
} from '@shared/constants';
import { getStorageValue, setStorageValue } from '@shared/storage';
import type {
  AccountSnapshot,
  ApiCredentials,
  DeltaApiEnvelope,
  DeltaPosition,
  DeltaProduct,
  DeltaStreamEvent,
  ExtensionMessage,
  EntryIntent,
  RiskSettings,
} from '@shared/types';
import { DeltaApiClient } from '@delta/api-client';
import { getProductBySymbol } from '@delta/instruments';
import { getOpenPositions, getPosition } from '@delta/positions';
import { closePosition, getOpenOrders, placeOrder, setProductLeverage } from '@delta/orders';
import { clearPositionProtection, setPositionProtection } from '@delta/protection';
import { computeProtection } from '@trading/risk';
import { WebSocketManager } from './websocket-manager';

const wsManager = new WebSocketManager();
const processingProducts = new Map<number, Promise<void>>();
// One global in-flight lock serializes submissions for the configured product.
// Existing positions and other open entry orders are allowed; the position is
// re-read after each fill and protection is reconciled against the aggregate.
let entryRequestInFlight = false;

async function readEntryIntent(): Promise<EntryIntent | undefined> {
  return getStorageValue<EntryIntent>(STORAGE_KEYS.ENTRY_INTENT);
}

async function writeEntryIntent(intent: EntryIntent): Promise<void> {
  await setStorageValue(STORAGE_KEYS.ENTRY_INTENT, intent);
}

async function clearEntryIntent(): Promise<void> {
  await chrome.storage.local.remove(STORAGE_KEYS.ENTRY_INTENT);
}

async function credentials(): Promise<ApiCredentials> {
  const value = await getStorageValue<ApiCredentials>(STORAGE_KEYS.CREDENTIALS);
  if (!value?.apiKey || !value?.apiSecret) throw new Error('Save your Delta Demo API credentials first.');
  return value;
}

async function settings(): Promise<RiskSettings> {
  const saved = await getStorageValue<Partial<RiskSettings>>(STORAGE_KEYS.SETTINGS);
  const migrated = await getStorageValue<boolean>(STORAGE_KEYS.SETTINGS_MIGRATION_041);
  if (!migrated) {
    // v0.4.1 changes the default protection model to a single immediate
    // exchange-native trailing SL, 10 price points from CMP. Preserve other
    // saved preferences (instrument, TP, quantity, leverage, trigger method).
    const upgraded: RiskSettings = {
      ...DEFAULT_RISK_SETTINGS,
      ...saved,
      stopLossDistance: 0,
      trailingDistance: 10,
    };
    await setStorageValue(STORAGE_KEYS.SETTINGS, upgraded);
    await setStorageValue(STORAGE_KEYS.SETTINGS_MIGRATION_041, true);
    return upgraded;
  }
  return { ...DEFAULT_RISK_SETTINGS, ...saved };
}

function clientFor(creds: ApiCredentials): DeltaApiClient {
  return new DeltaApiClient(creds.baseUrl || DEFAULT_REST_URL);
}

async function getInstrument(
  client: DeltaApiClient,
  creds: ApiCredentials,
  symbol: string,
): Promise<DeltaProduct> {
  return getProductBySymbol(client, creds, symbol);
}

async function ensureProtection(
  position: DeltaPosition,
  reason: string,
): Promise<void> {
  const cfg = await settings();
  if (!cfg.autoProtect || cfg.manualOverride) return;
  if (!position || Number(position.size) === 0) return;

  const creds = await credentials();
  const client = clientFor(creds);
  const symbol = position.product_symbol || cfg.productSymbol || DEFAULT_PRODUCT_SYMBOL;
  const product = await getInstrument(client, creds, symbol);
  const active = processingProducts.get(product.id);
  if (active) return active;

  const task = (async () => {
    try {
      const computed = computeProtection(position, cfg, product);
      const hasStop = computed.stopLossPrice != null;
      const hasTarget = computed.takeProfitPrice != null;
      const hasTrail = cfg.trailingDistance > 0;
      if (!hasStop && !hasTarget && !hasTrail) {
        throw new Error('Auto-protect is enabled but no protection distance is configured.');
      }
      const result = await setPositionProtection(client, creds, {
        productId: product.id,
        productSymbol: product.symbol,
        tickSize: Number(product.tick_size),
        positionSize: Number(position.size),
        // Native trailing is the active stop method when configured; the fixed
        // SL distance is retained as a setting but not sent simultaneously.
        stopLossPrice: hasTrail ? undefined : computed.stopLossPrice,
        takeProfitPrice: computed.takeProfitPrice,
        trailAmount: hasTrail ? cfg.trailingDistance : undefined,
        triggerMethod: cfg.triggerMethod,
      });
      console.info('[DeltaScalper] Position protection', reason, result.action, {
        symbol, size: position.size, entry: position.entry_price, ...computed,
      });
      await chrome.runtime.sendMessage({
        type: 'DELTA_PROTECTION_STATUS',
        payload: { ok: true, reason, symbol, position, protection: { ...computed, stopLossPrice: hasTrail ? 'Native trailing stop' : computed.stopLossPrice }, trailingDistance: cfg.trailingDistance, action: result.action, trailing: result.trailing, stopOrderId: result.stopOrderId, takeProfitOrderId: result.takeProfitOrderId },
      }).catch(() => undefined);
    } catch (error) {
      console.error('[DeltaScalper] Protection failed', error);
      await chrome.runtime.sendMessage({
        type: 'DELTA_PROTECTION_STATUS',
        payload: { ok: false, reason, error: error instanceof Error ? error.message : String(error) },
      }).catch(() => undefined);
      throw error;
    }
  })();
  processingProducts.set(product.id, task);
  try {
    await task;
  } finally {
    if (processingProducts.get(product.id) === task) processingProducts.delete(product.id);
  }
}

async function syncAndProtect(): Promise<AccountSnapshot> {
  const creds = await credentials();
  const client = clientFor(creds);
  const cfg = await settings();
  const [positions, product] = await Promise.all([
    getOpenPositions(client, creds),
    getInstrument(client, creds, cfg.productSymbol),
  ]);
  const relevant = positions.filter((p) =>
    Number(p.size) !== 0 && (p.product_symbol === cfg.productSymbol || p.product_id === product.id)
  );
  const orders = await getOpenOrders(client, creds, product.id);
  const errors: string[] = [];
  try {
    // Use the direct product position endpoint as the authoritative flat check;
    // the margined-position list can lag after fills/position changes.
    const livePosition = await getPosition(client, creds, product.id);
    if (Number(livePosition?.size ?? 0) === 0) {
      await clearPositionProtection(client, creds, product.id);
    } else if (cfg.autoProtect && !cfg.manualOverride) {
      await ensureProtection(livePosition, 'startup/reconciliation');
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  return { positions: relevant, orders, errors };
}

async function getCurrentPosition(): Promise<DeltaPosition | null> {
  const creds = await credentials();
  const cfg = await settings();
  const client = clientFor(creds);
  const product = await getInstrument(client, creds, cfg.productSymbol);
  const position = await getPosition(client, creds, product.id);
  return Number(position?.size ?? 0) === 0 ? null : position;
}

async function processFill(data: Record<string, unknown>): Promise<void> {
  const cfg = await settings();
  const symbol = String(data.sy ?? data.symbol ?? '');
  if (symbol && symbol !== cfg.productSymbol) return;

  const fillId = String(data.f ?? data.fill_id ?? '');
  if (!fillId) return;
  const processed = (await getStorageValue<string[]>(STORAGE_KEYS.PROCESSED_FILLS)) ?? [];
  if (processed.includes(fillId)) return;
  await setStorageValue(STORAGE_KEYS.PROCESSED_FILLS, [...processed.slice(-499), fillId]);

  // Let Delta apply the fill before reading its authoritative position snapshot.
  await new Promise((resolve) => setTimeout(resolve, 180));
  const position = await getCurrentPosition();
  if (position) await ensureProtection(position, `fill:${fillId}`);
}

async function openMarketPosition(side: 'buy' | 'sell'): Promise<unknown> {
  // Acquire in-memory guard synchronously, then persist an intent before any
  // network request. A worker restart therefore cannot silently unlock entries.
  if (entryRequestInFlight) {
    throw new Error('A BUY/SELL request is already being processed. Wait and check Delta before retrying.');
  }
  entryRequestInFlight = true;
  const intent: EntryIntent = {
    id: crypto.randomUUID(),
    clientOrderId: crypto.randomUUID().replaceAll('-', '').slice(0, 32),
    side,
    createdAt: Date.now(),
    phase: 'preparing',
  };
  let ownsIntent = false;
  try {
    const existingIntent = await readEntryIntent();
    if (existingIntent) {
      throw new Error(`Entry safety lock is active (${existingIntent.side.toUpperCase()}, ${existingIntent.phase}). Check Delta position and open orders before clearing it in Settings.`);
    }
    await writeEntryIntent(intent);
    ownsIntent = true;
    return await openMarketPositionLocked(side, intent);
  } catch (error) {
    // Only a failure before the order-submission phase is safe to unlock
    // automatically. Any ambiguous API result keeps the persistent lock.
    if (ownsIntent && intent.phase === 'preparing') await clearEntryIntent();
    throw error;
  } finally {
    entryRequestInFlight = false;
  }
}

async function openMarketPositionLocked(side: 'buy' | 'sell', intent: EntryIntent): Promise<unknown> {
  const cfg = await settings();
  if (!Number.isFinite(cfg.defaultQuantity) || cfg.defaultQuantity <= 0) {
    throw new Error('Set a default quantity greater than zero in Settings first.');
  }
  if (!cfg.autoProtect || cfg.manualOverride) {
    throw new Error('Enable automatic protection and turn off global manual override in Settings before placing trades.');
  }
  if (cfg.stopLossDistance <= 0 && cfg.takeProfitDistance <= 0 && cfg.trailingDistance <= 0) {
    throw new Error('Configure at least one of stop loss, take profit or trailing distance before trading.');
  }

  const creds = await credentials();
  const client = clientFor(creds);
  const product = await getInstrument(client, creds, cfg.productSymbol);

  // Existing positions and pending entry orders do not block another entry.
  // The floating UI warns before submission; this in-flight lock still prevents
  // two simultaneous extension requests from racing each other.
  intent.productId = product.id;
  await writeEntryIntent(intent);

  // Mark as ambiguous before issuing the POST: a timeout can occur after Delta
  // accepted the order, so never auto-release this lock on a transport error.
  intent.phase = 'unknown';
  await writeEntryIntent(intent);
  const order = await placeOrder(client, {
    productId: product.id,
    side,
    size: cfg.defaultQuantity,
    orderType: 'market_order',
    clientOrderId: intent.clientOrderId,
  }, creds.apiKey, creds.apiSecret);
  intent.phase = 'submitted';
  await writeEntryIntent(intent);

  // Do not calculate protection from the requested/quoted price. Wait for Delta's
  // authoritative position snapshot and use its actual average entry price.
  let position: DeltaPosition | null = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const current = await getPosition(client, creds, product.id);
    if (Number(current?.size ?? 0) !== 0) {
      position = current;
      break;
    }
  }
  if (!position) {
    intent.phase = 'unknown';
    intent.detail = 'Order submitted but position fill was not confirmed.';
    await writeEntryIntent(intent);
    throw new Error('Delta accepted the market order, but the filled position was not confirmed yet. The safety lock is retained; check Delta before clearing it.');
  }
  intent.phase = 'filled';
  await writeEntryIntent(intent);
  try {
    await ensureProtection(position, `floating-ui-${side}-entry`);
  } catch (protectionError) {
    intent.phase = 'protection_failed';
    intent.detail = protectionError instanceof Error ? protectionError.message : String(protectionError);
    await writeEntryIntent(intent);
    // Do not auto-close the aggregate position here: this entry may have
    // increased, reduced, or reversed a position that existed before the click.
    // Closing the whole aggregate could unintentionally liquidate older exposure.
    throw new Error(`CRITICAL: order filled, but aggregate position protection could not be verified. Manage or close the position on Delta immediately. Protection error: ${protectionError instanceof Error ? protectionError.message : String(protectionError)}`);
  }

  await clearEntryIntent();
  return { order, position, protected: true };
}

async function applyManualProtection(payload: {
  stopLossPrice?: number; takeProfitPrice?: number; trailAmount?: number;
}): Promise<unknown> {
  const creds = await credentials();
  const cfg = await settings();
  const client = clientFor(creds);
  const product = await getInstrument(client, creds, cfg.productSymbol);
  const position = await getPosition(client, creds, product.id);
  if (!position || Number(position.size) === 0) throw new Error('No open position found for this instrument.');
  return setPositionProtection(client, creds, {
    productId: product.id,
    productSymbol: product.symbol,
    positionSize: Number(position.size),
    tickSize: Number(product.tick_size),
    ...payload,
    triggerMethod: cfg.triggerMethod,
  });
}

async function handle(message: ExtensionMessage): Promise<unknown> {
  switch (message.type) {
    case 'PING':
    case 'GET_STATUS':
      return { ok: true, streams: wsManager.getStatus(), settings: await settings(), entryIntent: await readEntryIntent() };

    case 'RECONCILE_SAFETY_STATE': {
      const intent = await readEntryIntent();
      if (!intent) return { ok: true, cleared: true, message: 'No entry safety lock is active.' };
      // Only a known protection failure can be auto-resolved. Unknown/submitted
      // entry requests must never be cleared by a flat snapshot alone.
      if (intent.phase !== 'protection_failed') {
        return { ok: true, cleared: false, message: `Entry request is ${intent.phase}; manual reconciliation is required.` };
      }
      if (Date.now() - intent.createdAt < 60_000) {
        return { ok: true, cleared: false, message: 'Safety hold is active; waiting before automatic reconciliation.' };
      }
      const creds = await credentials();
      const cfg = await settings();
      const client = clientFor(creds);
      const product = await getInstrument(client, creds, cfg.productSymbol);
      const [position, orders] = await Promise.all([
        getPosition(client, creds, product.id),
        getOpenOrders(client, creds, product.id),
      ]);
      if (Number(position?.size ?? 0) !== 0) {
        return { ok: true, cleared: false, message: 'Delta still reports an open position. Entry lock retained.' };
      }
      // Do not clear if ANY open order remains. This includes orphaned reduce-only
      // SL/TP/trailing orders, which must be reconciled manually rather than ignored.
      if (orders.length) {
        return { ok: true, cleared: false, message: `${orders.length} open order(s) remain on Delta. Entry lock retained; inspect/cancel/reconcile them first.` };
      }
      await clearPositionProtection(client, creds, product.id);
      await clearEntryIntent();
      return { ok: true, cleared: true, message: 'Delta confirms no position and no open orders. Stale protection state and entry lock cleared.' };
    }

    case 'CLEAR_ENTRY_LOCK': {
      const intent = await readEntryIntent();
      if (!intent) return { ok: true, cleared: true, message: 'No entry safety lock is active.' };
      if (Date.now() - intent.createdAt < 60_000) {
        throw new Error('For safety, wait at least 60 seconds after the uncertain entry request before attempting reconciliation.');
      }
      const creds = await credentials();
      const cfg = await settings();
      const client = clientFor(creds);
      const product = await getInstrument(client, creds, cfg.productSymbol);
      const [position, orders] = await Promise.all([
        getPosition(client, creds, product.id),
        getOpenOrders(client, creds, product.id),
      ]);
      if (Number(position?.size ?? 0) !== 0) throw new Error('A position is still open on Delta. Close/manage it first; safety lock was not cleared.');
      if (orders.length) throw new Error(`${orders.length} open order(s) remain on Delta, including any protective orders. Reconcile/cancel them before clearing the lock.`);
      await clearPositionProtection(client, creds, product.id);
      await clearEntryIntent();
      return { ok: true, cleared: true, message: 'Delta confirms no position and no open orders. Stale protection state and entry lock cleared.' };
    }

    case 'SAVE_CREDENTIALS': {
      const apiKey = message.payload.apiKey.trim();
      const apiSecret = message.payload.apiSecret.trim();
      if (!apiKey || !apiSecret) throw new Error('Both API Key and API Secret are required.');
      await setStorageValue(STORAGE_KEYS.CREDENTIALS, {
        apiKey, apiSecret, baseUrl: DEFAULT_REST_URL, wsUrl: DEFAULT_WS_URL,
      } satisfies ApiCredentials);
      return { ok: true };
    }

    case 'TEST_CONNECTION': {
      const creds = await credentials();
      const client = clientFor(creds);
      await getInstrument(client, creds, (await settings()).productSymbol);
      return { ok: true, message: 'Delta Demo REST authentication successful.' };
    }

    case 'SAVE_SETTINGS': {
      const next = { ...DEFAULT_RISK_SETTINGS, ...message.payload };
      if (next.stopLossDistance < 0 || next.takeProfitDistance < 0 || next.trailingDistance < 0) {
        throw new Error('Risk distances cannot be negative.');
      }
      await setStorageValue(STORAGE_KEYS.SETTINGS, next);
      if (next.leverage > 0) {
        const creds = await credentials();
        const client = clientFor(creds);
        const product = await getInstrument(client, creds, next.productSymbol);
        await setProductLeverage(client, creds, product.id, next.leverage);
      }
      // Apply an edited trailing distance to an already-open position immediately.
      // ensureProtection reconciles the existing single SL leg instead of adding
      // a second full-size stop order.
      if (next.autoProtect && !next.manualOverride) {
        const position = await getCurrentPosition();
        if (position) await ensureProtection(position, 'settings-updated');
      }
      return { ok: true, settings: next };
    }

    case 'CONNECT_STREAMS': {
      const creds = await credentials();
      wsManager.connect(creds);
      return { ok: true };
    }

    case 'DISCONNECT_STREAMS':
      wsManager.disconnect();
      return { ok: true };

    case 'SYNC_STATE': {
      const snapshot = await syncAndProtect();
      return { ok: true, data: snapshot };
    }

    case 'GET_POSITION':
      return { ok: true, data: await getCurrentPosition() };

    case 'SET_PROTECTION':
      return { ok: true, data: await applyManualProtection(message.payload) };

    case 'SET_MANUAL_OVERRIDE': {
      const cfg = await settings();
      cfg.manualOverride = message.payload.enabled;
      await setStorageValue(STORAGE_KEYS.SETTINGS, cfg);
      if (!cfg.manualOverride && cfg.autoProtect) {
        const position = await getCurrentPosition();
        if (position) await ensureProtection(position, 'automation-resumed');
      }
      return { ok: true, manualOverride: cfg.manualOverride };
    }

    case 'OPEN_POSITION':
      return { ok: true, data: await openMarketPosition(message.payload.side) };

    case 'SET_LEVERAGE': {
      const creds = await credentials();
      const cfg = await settings();
      const client = clientFor(creds);
      const product = await getInstrument(client, creds, cfg.productSymbol);
      await setProductLeverage(client, creds, product.id, message.payload.leverage);
      cfg.leverage = message.payload.leverage;
      await setStorageValue(STORAGE_KEYS.SETTINGS, cfg);
      return { ok: true, leverage: cfg.leverage };
    }

    case 'CLOSE_POSITION':
    case 'PARTIAL_EXIT': {
      const creds = await credentials();
      const cfg = await settings();
      const client = clientFor(creds);
      const product = await getInstrument(client, creds, cfg.productSymbol);
      const position = await getPosition(client, creds, product.id);
      const size = Number(position?.size ?? 0);
      if (!size) throw new Error('No open position to exit.');
      const exitSize = message.type === 'PARTIAL_EXIT'
        ? Math.max(1, Math.min(Math.floor(Math.abs(size) * message.payload.percent / 100), Math.abs(size)))
        : Math.abs(size);
      return {
        ok: true,
        data: await closePosition(client, creds, product.id, Math.sign(size) * exitSize),
      };
    }

    default:
      throw new Error('Unsupported extension message.');
  }
}

wsManager.addListener((event: DeltaStreamEvent) => {
  if (event.socket === 'private' && event.type === 'v2/user_trades') {
    const data = event.data as Record<string, unknown>;
    void processFill(data).catch((error) => console.error('[DeltaScalper] Fill processing failed', error));
  }
  if (event.socket === 'private' && event.type === 'positions') {
    const data = event.data as Record<string, unknown>;
    if (data.action === 'create' || data.action === 'update') {
      void getCurrentPosition()
        .then((position) => position && ensureProtection(position, 'position-event'))
        .catch((error) => console.error('[DeltaScalper] Position sync failed', error));
    }
  }
  if (event.socket === 'private' && event.type === 'fill_sequence_gap') {
    void syncAndProtect().catch((error) => console.error('[DeltaScalper] Gap reconciliation failed', error));
  }
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('delta-scalper-reconcile', { periodInMinutes: 1 });
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create('delta-scalper-reconcile', { periodInMinutes: 1 });
  void resume();
});

async function resume(): Promise<void> {
  try {
    const creds = await getStorageValue<ApiCredentials>(STORAGE_KEYS.CREDENTIALS);
    if (!creds?.apiKey || !creds.apiSecret) return;
    wsManager.connect(creds);
    await syncAndProtect();
  } catch (error) {
    console.warn('[DeltaScalper] Startup recovery deferred:', error);
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'delta-scalper-reconcile') {
    void resume();
  }
});

chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
  void handle(message).then(sendResponse).catch((error: unknown) => {
    sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
  });
  return true;
});
