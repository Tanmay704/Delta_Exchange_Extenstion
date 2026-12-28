import { DeltaApiClient } from './api-client';
import type { ApiCredentials, DeltaApiEnvelope, DeltaOrder } from '@shared/types';

export interface BracketPrices {
  productId: number;
  productSymbol: string;
  positionSize: number;
  stopLossPrice?: number;
  takeProfitPrice?: number;
  trailAmount?: number;
  tickSize: number;
  triggerMethod: 'mark_price' | 'last_traded_price' | 'spot_price';
}

const STATE_PREFIX = 'delta_scalper_native_protection_';
type Leg = 'sl' | 'tp';
type StoredLeg = { id: number; clientOrderId: string; side: 'buy' | 'sell'; size: number; kind: 'fixed' | 'trailing' | 'target'; pendingAt?: number };
type StoredState = { sl?: StoredLeg; tp?: StoredLeg; positionSide: 'long' | 'short' };

function tickRound(value: number, tick: number): string {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(tick) || tick <= 0) throw new Error('Invalid protection price or product tick size.');
  const rounded = Math.round(value / tick) * tick;
  const decimals = Math.max(0, (String(tick).split('.')[1] ?? '').length);
  return rounded.toFixed(decimals);
}

function unwrap<T>(response: DeltaApiEnvelope<T> | T): T {
  return response && typeof response === 'object' && 'result' in response ? (response as DeltaApiEnvelope<T>).result : response as T;
}

async function activeStops(client: DeltaApiClient, credentials: ApiCredentials, productId: number): Promise<DeltaOrder[]> {
  const response = await client.request<DeltaApiEnvelope<DeltaOrder[]>>({
    path: `/v2/orders?product_id=${productId}&state=open`,
    apiKey: credentials.apiKey, apiSecret: credentials.apiSecret,
  });
  return unwrap(response) ?? [];
}

async function getOrderById(
  client: DeltaApiClient, credentials: ApiCredentials, orderId: number,
): Promise<DeltaOrder | undefined> {
  const response = await client.request<DeltaApiEnvelope<DeltaOrder>>({
    path: `/v2/orders/${orderId}`,
    apiKey: credentials.apiKey, apiSecret: credentials.apiSecret,
  });
  return unwrap(response);
}

async function findOrderByClientId(
  client: DeltaApiClient, credentials: ApiCredentials, clientOrderId: string,
): Promise<DeltaOrder | undefined> {
  // Delta documents this endpoint as the canonical lookup for a submitted
  // client_order_id. Retry briefly because order indexing can lag the POST.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const response = await client.request<DeltaApiEnvelope<DeltaOrder>>({
        path: `/v2/orders/client_order_id/${encodeURIComponent(clientOrderId)}`,
        apiKey: credentials.apiKey, apiSecret: credentials.apiSecret,
      });
      const order = unwrap(response);
      if (order?.id) return order;
    } catch {
      // Retry transient not-yet-indexed responses; final fallback is the open list.
    }
    if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 250));
  }
  return undefined;
}


export function isTrailingOrderUnchanged(
  order: Pick<DeltaOrder, 'size' | 'trail_amount'> | undefined,
  positionSize: number,
  trailDistance: number,
): boolean {
  if (!order) return false;
  const currentTrail = Number(order.trail_amount);
  const requestedTrail = Number(signedTrailAmount(positionSize, trailDistance));
  return Number.isFinite(currentTrail)
    && currentTrail === requestedTrail
    && Number(order.size) === Math.abs(positionSize);
}

function asStoredLeg(order: DeltaOrder, clientOrderId: string, kind: StoredLeg['kind']): StoredLeg {
  return {
    id: order.id,
    clientOrderId: order.client_order_id || clientOrderId,
    side: order.side!,
    size: Number(order.size),
    kind,
  };
}

async function cancelLeg(client: DeltaApiClient, credentials: ApiCredentials, productId: number, leg?: StoredLeg): Promise<void> {
  if (!leg?.id) return;
  try {
    await client.request({ method: 'DELETE', path: '/v2/orders', body: { id: leg.id, product_id: productId }, apiKey: credentials.apiKey, apiSecret: credentials.apiSecret });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/open_order_not_found|order_not_found|not found/i.test(message)) throw error;
  }
}

async function createOrUpdateLeg(
  client: DeltaApiClient, credentials: ApiCredentials, params: BracketPrices,
  role: Leg, existing: StoredLeg | undefined, openOrders: DeltaOrder[],
  positionSide: 'long' | 'short',
): Promise<StoredLeg | undefined> {
  const isTrailing = role === 'sl' && (params.trailAmount ?? 0) > 0;
  const fixedStop = role === 'sl' && !isTrailing ? params.stopLossPrice : undefined;
  const target = role === 'tp' ? params.takeProfitPrice : undefined;
  if (fixedStop == null && target == null && !isTrailing) {
    await cancelLeg(client, credentials, params.productId, existing);
    return undefined;
  }

  const side = positionSide === 'long' ? 'sell' : 'buy';
  const size = Math.abs(params.positionSize);
  if (!Number.isInteger(size) || size <= 0) throw new Error('Position size is invalid; cannot size reduce-only protection.');
  const storedIsActive = existing && openOrders.some(o => o.id === existing.id);
  let discovered: StoredLeg | undefined = storedIsActive ? existing : undefined;
  let discoveredOrder: DeltaOrder | undefined = storedIsActive
    ? openOrders.find(order => order.id === existing?.id)
    : undefined;
  let clientOrderId = discovered?.clientOrderId ?? existing?.clientOrderId ?? `dsc${params.productId}${role}${Date.now().toString(36)}`;
  if (!discovered && existing?.clientOrderId) {
    const byClientId = await findOrderByClientId(client, credentials, existing.clientOrderId);
    if (byClientId && byClientId.state !== 'closed' && byClientId.state !== 'cancelled') {
      discoveredOrder = byClientId;
      discovered = asStoredLeg(byClientId, existing.clientOrderId, existing.kind);
    }
  }
  if (!discovered) {
    const match = openOrders.find(o => {
      const ownOrder = (o.client_order_id ?? '').startsWith(`dsc${params.productId}${role}`);
      return (o.client_order_id === existing?.clientOrderId || ownOrder)
        && o.state !== 'closed' && o.state !== 'cancelled';
    });
    if (match && match.side) {
      discoveredOrder = match;
      discovered = asStoredLeg(match, existing?.clientOrderId ?? match.client_order_id ?? clientOrderId, existing?.kind ?? (role === 'sl' ? (isTrailing ? 'trailing' : 'fixed') : 'target'));
    }
  }
  if (!discovered && existing?.id === 0) {
    const pendingAge = existing.pendingAt ? Date.now() - existing.pendingAt : 30_001;
    if (pendingAge < 30_000) {
      throw new Error(`Delta protection order ${existing.clientOrderId} is still awaiting exchange visibility (${Math.ceil((30_000 - pendingAge) / 1000)}s retry window). No duplicate order was submitted.`);
    }
    // The client-order-ID lookup and a fresh open-orders snapshot both completed
    // without finding the pending order. Rotate the ID and retry instead of
    // leaving the product permanently stuck behind an id=0 placeholder.
    clientOrderId = `dsc${params.productId}${role}${Date.now().toString(36)}`;
  }
  if (discovered?.side && discovered.side !== side) {
    await cancelLeg(client, credentials, params.productId, discovered);
    discovered = undefined;
    discoveredOrder = undefined;
  }

  // Do not PUT an unchanged native trailing order during periodic reconciliation.
  // Delta recalculates a trailing order's reference from the current market when
  // trail_amount is resubmitted; doing that every minute can make the stop appear
  // to loosen/reset. Keep the exchange-managed order untouched unless its actual
  // trail distance or protected quantity needs changing.
  if (isTrailing && discovered?.id && isTrailingOrderUnchanged(discoveredOrder, params.positionSize, params.trailAmount!)) {
    return asStoredLeg(discoveredOrder!, clientOrderId, 'trailing');
  }

  const price = fixedStop ?? target;
  // Delta's API/official SDK expects a signed trail amount: negative for sell-side
  // trailing stops and positive for buy-side trailing stops.
  const signedTrail = isTrailing ? signedTrailAmount(params.positionSize, params.trailAmount!) : undefined;
  // Persist the client ID before POST. If Delta accepts the order but its
  // verification endpoint is briefly stale, the next reconciliation can find
  // this exact order instead of submitting a duplicate protection leg.
  if (!discovered) {
    const key = `${STATE_PREFIX}${params.productId}`;
    const current = (await chrome.storage.local.get(key))[key] as StoredState | undefined;
    const pending: StoredLeg = {
      id: 0, clientOrderId, side, size,
      kind: isTrailing ? 'trailing' : role === 'tp' ? 'target' : 'fixed',
      pendingAt: Date.now(),
    };
    await chrome.storage.local.set({
      [key]: {
        ...(current ?? {}),
        [role]: pending,
        positionSide,
      } satisfies StoredState,
    });
  }

  const body: Record<string, unknown> = {
    product_id: params.productId,
    size,
    side,
    order_type: 'market_order',
    stop_order_type: role === 'sl' ? 'stop_loss_order' : 'take_profit_order',
    stop_trigger_method: params.triggerMethod,
    reduce_only: true,
    ...(isTrailing ? { trail_amount: String(signedTrail) } : { stop_price: tickRound(price!, params.tickSize) }),
    ...(!discovered ? { client_order_id: clientOrderId } : { id: discovered.id }),
  };

  // Delta's POST/PUT response already contains the exchange-assigned order ID
  // and latest order state. Preserve it; do not throw it away and depend only
  // on a separately indexed list/lookup that may lag behind the matching engine.
  let submitResponse: DeltaApiEnvelope<DeltaOrder> | DeltaOrder;
  if (discovered?.id) {
    // If only position size changed, omit trail_amount so Delta retains the
    // existing trailing reference. Send trail_amount only when the user changed
    // the configured distance or the existing order is not the requested type.
    const trailNeedsChange = isTrailing && Number(discoveredOrder?.trail_amount) !== Number(signedTrail);
    const editBody = {
      id: discovered.id, product_id: params.productId, size,
      ...(isTrailing ? (trailNeedsChange ? { trail_amount: String(signedTrail) } : {}) : { stop_price: tickRound(price!, params.tickSize) }),
    };
    submitResponse = await client.request<DeltaApiEnvelope<DeltaOrder> | DeltaOrder>({ method: 'PUT', path: '/v2/orders', body: editBody, apiKey: credentials.apiKey, apiSecret: credentials.apiSecret });
  } else {
    submitResponse = await client.request<DeltaApiEnvelope<DeltaOrder> | DeltaOrder>({ method: 'POST', path: '/v2/orders', body, apiKey: credentials.apiKey, apiSecret: credentials.apiSecret });
  }

  let confirmed: DeltaOrder | undefined = unwrap(submitResponse);
  if (!confirmed?.id) {
    // Some deployments may return a minimal response. Resolve by the returned
    // client ID or known order ID, then fall back to the active-order snapshot.
    confirmed = await findOrderByClientId(client, credentials, clientOrderId);
    if (!confirmed && discovered?.id) confirmed = await getOrderById(client, credentials, discovered.id);
    if (!confirmed) {
      const refreshed = await activeStops(client, credentials, params.productId);
      confirmed = refreshed.find(o => (o.id === discovered?.id) || o.client_order_id === clientOrderId);
    }
  }
  if (!confirmed?.id || confirmed.state === 'cancelled' || confirmed.state === 'closed') {
    throw new Error(`Delta accepted the ${role === 'sl' ? 'stop-loss' : 'take-profit'} request but the active order could not be verified. Protection is unconfirmed.`);
  }
  if (confirmed.reduce_only !== true && confirmed.reduce_only !== 'true') {
    throw new Error(`Delta ${role} order ${confirmed.id} is not confirmed reduce-only; refusing to report protection as active.`);
  }
  if (confirmed.side !== side || Number(confirmed.size) !== size) {
    throw new Error(`Delta ${role} order ${confirmed.id} does not match the current position side/size; protection is unconfirmed.`);
  }
  if (confirmed.stop_order_type && confirmed.stop_order_type !== (role === 'sl' ? 'stop_loss_order' : 'take_profit_order')) {
    throw new Error(`Delta ${role} order ${confirmed.id} has unexpected stop_order_type ${confirmed.stop_order_type}.`);
  }
  if (isTrailing && Math.abs(Number(confirmed.trail_amount)) !== Math.abs(params.trailAmount!)) {
    throw new Error(`Delta trailing order ${confirmed.id} returned a different trail amount; protection is unconfirmed.`);
  }
  return { id: confirmed.id, clientOrderId, side, size, kind: isTrailing ? 'trailing' : role === 'tp' ? 'target' : 'fixed' };
}

export function signedTrailAmount(positionSize: number, trailDistance: number): string {
  if (!Number.isFinite(positionSize) || positionSize === 0 || !Number.isFinite(trailDistance) || trailDistance <= 0) throw new Error('A non-zero position and positive trailing distance are required.');
  // Protective order side is opposite the position: sell for long, buy for short.
  return String(positionSize > 0 ? -Math.abs(trailDistance) : Math.abs(trailDistance));
}

export async function setPositionProtection(
  client: DeltaApiClient,
  credentials: ApiCredentials,
  params: BracketPrices,
): Promise<{ action: 'created' | 'updated'; result: unknown; trailing: boolean; stopOrderId?: number; takeProfitOrderId?: number }> {
  if (!Number.isFinite(params.positionSize) || params.positionSize === 0) throw new Error('Cannot protect a flat or invalid position.');
  if (params.stopLossPrice == null && params.takeProfitPrice == null && !(params.trailAmount && params.trailAmount > 0)) throw new Error('Configure at least one of stop loss, take profit or trailing distance.');

  const positionSide = params.positionSize > 0 ? 'long' : 'short';
  const stateKey = `${STATE_PREFIX}${params.productId}`;
  const stored = (await chrome.storage.local.get(stateKey))[stateKey] as StoredState | undefined;
  const old = stored?.positionSide === positionSide ? stored : undefined;
  if (stored && !old) {
    await cancelLeg(client, credentials, params.productId, stored.sl);
    await cancelLeg(client, credentials, params.productId, stored.tp);
    await chrome.storage.local.remove(stateKey);
  }
  const open = await activeStops(client, credentials, params.productId);
  const sl = await createOrUpdateLeg(client, credentials, params, 'sl', old?.sl, open, positionSide);
  await chrome.storage.local.set({ [stateKey]: { ...(sl ? { sl } : {}), ...(old?.tp ? { tp: old.tp } : {}), positionSide } satisfies StoredState });
  const tp = await createOrUpdateLeg(client, credentials, params, 'tp', old?.tp, open, positionSide);
  const state: StoredState = { ...(sl ? { sl } : {}), ...(tp ? { tp } : {}), positionSide };
  await chrome.storage.local.set({ [stateKey]: state });
  return {
    action: old ? 'updated' : 'created', result: { stopLoss: sl, takeProfit: tp },
    trailing: sl?.kind === 'trailing', stopOrderId: sl?.id, takeProfitOrderId: tp?.id,
  };
}

export async function clearPositionProtection(client: DeltaApiClient, credentials: ApiCredentials, productId: number): Promise<void> {
  const key = `${STATE_PREFIX}${productId}`;
  const stored = (await chrome.storage.local.get(key))[key] as StoredState | undefined;
  if (stored?.sl) await cancelLeg(client, credentials, productId, stored.sl);
  if (stored?.tp) await cancelLeg(client, credentials, productId, stored.tp);
  await chrome.storage.local.remove(key);
}
