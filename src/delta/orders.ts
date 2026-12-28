import { DeltaApiClient } from './api-client';
import type { ApiCredentials, DeltaApiEnvelope, DeltaOrder } from '@shared/types';

export async function getOpenOrders(
  client: DeltaApiClient,
  credentials: ApiCredentials,
  productId: number,
): Promise<DeltaOrder[]> {
  const response = await client.request<DeltaApiEnvelope<DeltaOrder[]>>({
    path: `/v2/orders?product_id=${productId}&state=open`,
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
  });
  return response.result ?? [];
}

export async function closePosition(
  client: DeltaApiClient,
  credentials: ApiCredentials,
  productId: number,
  signedSize: number,
): Promise<unknown> {
  if (!Number.isFinite(signedSize) || signedSize === 0) {
    throw new Error('There is no open position to close.');
  }
  return client.request({
    method: 'POST',
    path: '/v2/orders',
    body: {
      product_id: productId,
      side: signedSize > 0 ? 'sell' : 'buy',
      size: Math.abs(signedSize),
      order_type: 'market_order',
      reduce_only: true,
    },
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
  });
}

export async function setProductLeverage(
  client: DeltaApiClient,
  credentials: ApiCredentials,
  productId: number,
  leverage: number,
): Promise<unknown> {
  if (!Number.isFinite(leverage) || leverage < 1) {
    throw new Error('Leverage must be at least 1.');
  }
  return client.request({
    method: 'POST',
    path: `/v2/products/${productId}/orders/leverage`,
    body: { leverage },
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
  });
}

// Legacy scaffold entry-order helper retained for callers outside this protection workflow.
export async function placeOrder(
  client: DeltaApiClient,
  order: { productId: number; side: 'buy' | 'sell'; size: number; orderType: 'limit_order' | 'market_order'; limitPrice?: string; clientOrderId?: string },
  apiKey: string,
  apiSecret: string,
): Promise<unknown> {
  if (!Number.isInteger(order.productId) || order.productId <= 0) {
    throw new Error('A valid Delta product ID is required.');
  }
  if (!Number.isFinite(order.size) || order.size <= 0) {
    throw new Error('Order quantity must be greater than zero.');
  }
  return client.request({
    method: 'POST',
    path: '/v2/orders',
    body: {
      product_id: order.productId,
      side: order.side,
      size: order.size,
      order_type: order.orderType,
      ...(order.limitPrice ? { limit_price: order.limitPrice } : {}),
      ...(order.clientOrderId ? { client_order_id: order.clientOrderId } : {}),
    },
    apiKey,
    apiSecret,
  });
}
