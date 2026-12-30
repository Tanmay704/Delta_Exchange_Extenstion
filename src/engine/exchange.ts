import type { OrderInfo, ProductMeta, Side } from '@shared/types';

/** `rejected`: the exchange answered and refused. `unknown`: no reliable answer (timeout, network, 5xx). */
export class ExchangeError extends Error {
  constructor(
    message: string,
    public readonly kind: 'rejected' | 'unknown',
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ExchangeError';
  }
}

export interface PlaceMarketArgs {
  productId: number;
  side: Side;
  size: number;
  clientOrderId: string;
  reduceOnly?: boolean;
}
export interface PlaceStopArgs {
  productId: number;
  side: Side; // exit side
  size: number;
  stopPrice: string;
  clientOrderId: string;
}
export interface PlaceLimitArgs {
  productId: number;
  side: Side; // exit side
  size: number;
  limitPrice: string;
  clientOrderId: string;
}
export interface EditArgs {
  orderId: number;
  productId: number;
  stopPrice?: string;
  limitPrice?: string;
}

/** Everything the engine needs from the exchange. The REST client and the test fake both implement it. */
export interface Exchange {
  getProduct(symbol: string): Promise<ProductMeta>;
  placeMarket(a: PlaceMarketArgs): Promise<OrderInfo>;
  placeStop(a: PlaceStopArgs): Promise<OrderInfo>;
  placeLimit(a: PlaceLimitArgs): Promise<OrderInfo>;
  editOrder(a: EditArgs): Promise<OrderInfo>;
  cancelOrder(orderId: number, productId: number): Promise<void>;
  cancelAll(productId: number): Promise<void>;
  getPosition(productId: number): Promise<{ size: number; entryPrice: number }>;
  getOpenOrders(productId: number): Promise<OrderInfo[]>;
  getOrderByClientId(clientOrderId: string): Promise<OrderInfo | null>;
  getOrder(orderId: number): Promise<OrderInfo | null>;
  setLeverage(productId: number, leverage: number): Promise<void>;
}

export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}
