import type { OrderInfo, ProductMeta } from '../src/shared/types';
import { ExchangeError, type EditArgs, type Exchange, type KV, type PlaceLimitArgs, type PlaceMarketArgs, type PlaceStopArgs } from '../src/engine/exchange';

export class MemKV implements KV {
  data = new Map<string, unknown>();
  async get<T>(k: string) { return structuredClone(this.data.get(k)) as T | undefined; }
  async set(k: string, v: unknown) { this.data.set(k, structuredClone(v)); }
}

export const PRODUCT: ProductMeta = { id: 27, symbol: 'BTCUSD', tickSize: '0.5', contractValue: 0.001 };

/** In-memory exchange. Market orders fill instantly at `price`. Failures can be queued per method. */
export class FakeExchange implements Exchange {
  price = 100000;
  position = 0;
  nextId = 1;
  orders = new Map<number, OrderInfo>();
  calls: string[] = [];
  failures = new Map<string, Array<Error>>();
  marketResponseHasFill = true;
  onMarket?: (a: PlaceMarketArgs) => void;

  fail(method: string, e: Error, times = 1) { this.failures.set(method, Array.from({ length: times }, () => e)); }
  private check(method: string) {
    this.calls.push(method);
    const q = this.failures.get(method);
    if (q && q.length) throw q.shift()!;
  }
  open() { return [...this.orders.values()].filter((o) => o.state === 'open'); }

  async getProduct(): Promise<ProductMeta> { this.check('getProduct'); return PRODUCT; }
  async placeMarket(a: PlaceMarketArgs): Promise<OrderInfo> {
    this.check('placeMarket');
    this.onMarket?.(a);
    const o: OrderInfo = {
      id: this.nextId++, clientOrderId: a.clientOrderId, state: 'closed', side: a.side, size: a.size, unfilledSize: 0,
      averageFillPrice: this.marketResponseHasFill ? this.price : undefined, reduceOnly: !!a.reduceOnly, orderType: 'market_order',
    };
    this.position += a.side === 'buy' ? a.size : -a.size;
    this.orders.set(o.id, o);
    return { ...o };
  }
  async placeStop(a: PlaceStopArgs): Promise<OrderInfo> {
    this.check('placeStop');
    const o: OrderInfo = { id: this.nextId++, clientOrderId: a.clientOrderId, state: 'open', side: a.side, size: a.size, unfilledSize: a.size, reduceOnly: true, stopOrderType: 'stop_loss_order', stopPrice: Number(a.stopPrice) };
    this.orders.set(o.id, o);
    return { ...o };
  }
  async placeLimit(a: PlaceLimitArgs): Promise<OrderInfo> {
    this.check('placeLimit');
    const o: OrderInfo = { id: this.nextId++, clientOrderId: a.clientOrderId, state: 'open', side: a.side, size: a.size, unfilledSize: a.size, reduceOnly: true, limitPrice: Number(a.limitPrice) };
    this.orders.set(o.id, o);
    return { ...o };
  }
  async editOrder(a: EditArgs): Promise<OrderInfo> {
    this.check('editOrder');
    const o = this.orders.get(a.orderId)!;
    if (a.stopPrice !== undefined) o.stopPrice = Number(a.stopPrice);
    if (a.limitPrice !== undefined) o.limitPrice = Number(a.limitPrice);
    return { ...o };
  }
  async cancelOrder(id: number) { this.check('cancelOrder'); const o = this.orders.get(id); if (o) o.state = 'cancelled'; }
  async cancelAll() { this.check('cancelAll'); for (const o of this.open()) o.state = 'cancelled'; }
  async getPosition() { this.check('getPosition'); return { size: this.position, entryPrice: this.price }; }
  async getOpenOrders() { this.check('getOpenOrders'); return this.open().map((o) => ({ ...o })); }
  async getOrderByClientId(cid: string) { this.check('getOrderByClientId'); const o = [...this.orders.values()].find((x) => x.clientOrderId === cid); return o ? { ...o } : null; }
  async getOrder(id: number) { this.check('getOrder'); const o = this.orders.get(id); return o ? { ...o } : null; }
  async setLeverage() { this.check('setLeverage'); }
}

export const rejected = (code = 'bad_request') => new ExchangeError(`Delta rejected: ${code}`, 'rejected', code);
export const unknownErr = () => new ExchangeError('timed out', 'unknown');
export const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
