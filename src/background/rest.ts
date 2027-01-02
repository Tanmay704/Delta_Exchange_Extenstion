import type { OrderInfo, ProductMeta, Side } from '@shared/types';
import {
  ExchangeError, type EditArgs, type Exchange, type PlaceLimitArgs, type PlaceMarketArgs, type PlaceStopArgs,
} from '../engine/exchange';
import { redact } from '../core/redact';

export interface Credentials { apiKey: string; apiSecret: string }

export interface RestConfig {
  baseUrl: () => string;
  credentials: () => Credentials | null;
  fetchFn?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

type Priority = 'high' | 'low';

const num = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** Maps a Delta order object (REST or stream) to OrderInfo. Returns null if it has no usable id. */
export function parseOrder(raw: unknown): OrderInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = num(o.id);
  if (id === undefined) return null;
  const size = num(o.size) ?? 0;
  return {
    id,
    clientOrderId: typeof o.client_order_id === 'string' ? o.client_order_id : undefined,
    state: String(o.state ?? ''),
    side: o.side === 'sell' ? 'sell' : 'buy',
    size,
    unfilledSize: num(o.unfilled_size) ?? 0,
    averageFillPrice: num(o.average_fill_price),
    reduceOnly: o.reduce_only === true || o.reduce_only === 'true',
    stopOrderType: typeof o.stop_order_type === 'string' ? o.stop_order_type : undefined,
    stopPrice: num(o.stop_price),
    limitPrice: num(o.limit_price),
    orderType: typeof o.order_type === 'string' ? o.order_type : undefined,
    cancellationReason: typeof o.cancellation_reason === 'string' ? o.cancellation_reason : undefined,
    productId: num(o.product_id),
  };
}

export class DeltaRest implements Exchange {
  private key: { secret: string; key: CryptoKey } | null = null;
  private blockedUntil = 0;
  private lowChain: Promise<unknown> = Promise.resolve();
  private skewMs = 0;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(private readonly cfg: RestConfig) {
    this.fetchFn = cfg.fetchFn ?? ((...a) => fetch(...a));
    this.now = cfg.now ?? Date.now;
    this.timeoutMs = cfg.timeoutMs ?? 8000;
  }

  // ---------------------------------------------------------------- Exchange

  async getProduct(symbol: string): Promise<ProductMeta> {
    const r = await this.call('GET', `/v2/products/${encodeURIComponent(symbol)}`, undefined, 'low');
    const p = (r as { result?: Record<string, unknown> }).result;
    const id = num(p?.id);
    const tick = p?.tick_size !== undefined ? String(p.tick_size) : undefined;
    const cv = num(p?.contract_value);
    if (!p || id === undefined || !tick || cv === undefined) throw new ExchangeError(`Product ${symbol} has unexpected data.`, 'rejected');
    return { id, symbol: String(p.symbol ?? symbol), tickSize: tick, contractValue: cv, maxLeverage: num(p.max_leverage_notional) };
  }

  async placeMarket(a: PlaceMarketArgs): Promise<OrderInfo> {
    return this.order({
      product_id: a.productId, side: a.side, size: a.size, order_type: 'market_order',
      client_order_id: a.clientOrderId, ...(a.reduceOnly ? { reduce_only: true } : {}),
    });
  }

  async placeStop(a: PlaceStopArgs): Promise<OrderInfo> {
    return this.order({
      product_id: a.productId, side: a.side, size: a.size, order_type: 'market_order',
      stop_order_type: 'stop_loss_order', stop_price: a.stopPrice, stop_trigger_method: 'last_traded_price',
      reduce_only: true, client_order_id: a.clientOrderId,
    });
  }

  async placeLimit(a: PlaceLimitArgs): Promise<OrderInfo> {
    return this.order({
      product_id: a.productId, side: a.side, size: a.size, order_type: 'limit_order', limit_price: a.limitPrice,
      time_in_force: 'gtc', reduce_only: true, client_order_id: a.clientOrderId,
    });
  }

  async editOrder(a: EditArgs): Promise<OrderInfo> {
    const body: Record<string, unknown> = { id: a.orderId, product_id: a.productId };
    if (a.stopPrice !== undefined) body.stop_price = a.stopPrice;
    if (a.limitPrice !== undefined) body.limit_price = a.limitPrice;
    const r = await this.call('PUT', '/v2/orders', body, 'low');
    return this.mustOrder(r);
  }

  async cancelOrder(orderId: number, productId: number): Promise<void> {
    await this.call('DELETE', '/v2/orders', { id: orderId, product_id: productId }, 'high');
  }

  async cancelAll(productId: number): Promise<void> {
    await this.call('DELETE', '/v2/orders/all', {
      product_id: productId, cancel_limit_orders: true, cancel_stop_orders: true, cancel_reduce_only_orders: true,
    }, 'high');
  }

  async getPosition(productId: number): Promise<{ size: number; entryPrice: number }> {
    const r = await this.call('GET', `/v2/positions?product_id=${productId}`, undefined, 'high');
    const p = (r as { result?: Record<string, unknown> | null }).result;
    return { size: num(p?.size) ?? 0, entryPrice: num(p?.entry_price) ?? 0 };
  }

  async getOpenOrders(productId: number): Promise<OrderInfo[]> {
    const r = await this.call('GET', `/v2/orders?product_ids=${productId}&states=open,pending`, undefined, 'low');
    const list = (r as { result?: unknown[] }).result ?? [];
    return list.map(parseOrder).filter((o): o is OrderInfo => o !== null);
  }

  async getOrderByClientId(clientOrderId: string): Promise<OrderInfo | null> {
    try {
      const r = await this.call('GET', `/v2/orders/client_order_id/${encodeURIComponent(clientOrderId)}`, undefined, 'high');
      return parseOrder((r as { result?: unknown }).result);
    } catch (e) {
      if (e instanceof ExchangeError && e.kind === 'rejected' && /not_found|404/i.test(`${e.code} ${e.message}`)) return null;
      throw e;
    }
  }

  async getOrder(orderId: number): Promise<OrderInfo | null> {
    try {
      const r = await this.call('GET', `/v2/orders/${orderId}`, undefined, 'low');
      return parseOrder((r as { result?: unknown }).result);
    } catch (e) {
      if (e instanceof ExchangeError && e.kind === 'rejected' && /not_found|404/i.test(`${e.code} ${e.message}`)) return null;
      throw e;
    }
  }

  async setLeverage(productId: number, leverage: number): Promise<void> {
    await this.call('POST', `/v2/products/${productId}/orders/leverage`, { leverage: String(leverage) }, 'low');
  }

  async testConnection(): Promise<{ ok: true; balances: number }> {
    const r = await this.call('GET', '/v2/wallet/balances', undefined, 'low');
    return { ok: true, balances: ((r as { result?: unknown[] }).result ?? []).length };
  }

  // ---------------------------------------------------------------- internals

  private async order(body: Record<string, unknown>): Promise<OrderInfo> {
    const r = await this.call('POST', '/v2/orders', body, 'high');
    return this.mustOrder(r);
  }

  private mustOrder(r: unknown): OrderInfo {
    const o = parseOrder((r as { result?: unknown }).result);
    if (!o) throw new ExchangeError('Exchange returned no order object.', 'unknown');
    return o;
  }

  private async signingKey(secret: string): Promise<CryptoKey> {
    if (this.key && this.key.secret === secret) return this.key.key;
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    this.key = { secret, key };
    return key;
  }

  private async sign(secret: string, message: string): Promise<string> {
    const sig = await crypto.subtle.sign('HMAC', await this.signingKey(secret), new TextEncoder().encode(message));
    return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /** Low-priority calls run one at a time and wait out rate limits. High-priority calls never queue. */
  private call(method: string, path: string, body: unknown, priority: Priority): Promise<unknown> {
    if (priority === 'high') return this.send(method, path, body);
    const run = this.lowChain.then(async () => {
      const wait = this.blockedUntil - this.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, Math.min(wait, 10_000)));
      return this.send(method, path, body);
    });
    this.lowChain = run.catch(() => undefined);
    return run;
  }

  private async send(method: string, path: string, body: unknown): Promise<unknown> {
    const creds = this.cfg.credentials();
    if (!creds) throw new ExchangeError('Locked. Unlock the extension in Settings.', 'rejected', 'locked');
    const payload = body === undefined ? '' : JSON.stringify(body);
    const timestamp = Math.floor((this.now() + this.skewMs) / 1000).toString();
    const signature = await this.sign(creds.apiSecret, `${method}${timestamp}${path}${payload}`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    let text: string;
    try {
      res = await this.fetchFn(`${this.cfg.baseUrl()}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'api-key': creds.apiKey, timestamp, signature },
        body: payload || undefined,
        cache: 'no-store',
        signal: controller.signal,
      });
      text = await res.text();
    } catch (e) {
      const why = controller.signal.aborted ? `timed out after ${this.timeoutMs / 1000}s` : 'network error';
      throw new ExchangeError(`${method} ${path.split('?')[0]} ${why}`, 'unknown');
    } finally {
      clearTimeout(timer);
    }
    const date = res.headers.get('date');
    if (date) {
      const skew = Date.parse(date) - this.now();
      this.skewMs = Math.abs(skew) > 2000 ? skew : 0;
    }
    if (res.status === 429) {
      const reset = Number(res.headers.get('x-rate-limit-reset'));
      this.blockedUntil = this.now() + (Number.isFinite(reset) && reset > 0 ? reset : 1000);
      throw new ExchangeError('Rate limited by Delta. Request was not processed.', 'rejected', 'rate_limited');
    }
    let json: { success?: boolean; error?: { code?: string; context?: Record<string, unknown> } } & Record<string, unknown>;
    try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
    if (res.status >= 500) throw new ExchangeError(`Delta server error ${res.status}`, 'unknown');
    if (!res.ok || json.success === false) {
      const code = json.error?.code ?? String(res.status);
      const clientIp = typeof json.error?.context?.client_ip === 'string' ? json.error.context.client_ip : null;
      let hint = '';
      if (/ip_not_whitelisted/i.test(code)) {
        hint = clientIp
          ? ` Your current IP is ${clientIp}. Open Delta → Profile → API Keys and add this IP to the key you are using.`
          : ' Add your current public IP to the API key whitelist on Delta (it may have changed).';
      } else if (/signature|expired/i.test(code)) {
        hint = ' Check your computer clock and API key permissions.';
      }
      const err = new ExchangeError(redact(`Delta rejected the request: ${code}.${hint}`, [creds.apiKey, creds.apiSecret]), 'rejected', code);
      if (clientIp) (err as ExchangeError & { clientIp: string }).clientIp = clientIp;
      throw err;
    }
    return json;
  }
}
