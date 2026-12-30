import type { OrderInfo } from '@shared/types';
import { parseOrder } from './rest';

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Last traded price from a public `trades` message.
 * The exact payload shape is confirmed by spike S3. This parser accepts the likely variants.
 */
export function parseTradePrice(msg: Record<string, unknown>): number | null {
  const direct = num(msg.price) ?? num(msg.p);
  if (direct !== null) return direct;
  for (const key of ['trades', 't', 'recent_trades', 'data']) {
    const list = msg[key];
    if (Array.isArray(list) && list.length > 0) {
      const last = list[list.length - 1] as Record<string, unknown> | unknown[];
      if (Array.isArray(last)) { const v = num(last[0]); if (v !== null) return v; }
      else if (last && typeof last === 'object') {
        const v = num(last.price) ?? num(last.p);
        if (v !== null) return v;
      }
    }
  }
  return null;
}

export function parseBook(msg: Record<string, unknown>): { bid: number; ask: number } | null {
  const bid = num(msg.bp);
  const ask = num(msg.ap);
  return bid !== null && ask !== null ? { bid, ask } : null;
}

/** Order update from the private `orders` channel. Accepts a flat or nested payload. */
export function parseOrderMessage(msg: Record<string, unknown>): OrderInfo | null {
  const nested = msg.order && typeof msg.order === 'object' ? (msg.order as Record<string, unknown>) : null;
  const flat = nested ?? msg;
  const o = parseOrder(flat);
  if (!o) return null;
  if (!o.productId) {
    const pid = num(msg.product_id);
    if (pid !== null) o.productId = pid;
  }
  return o;
}

/** Signed position size from the private `positions` channel, or null when the message is not a position. */
export function parsePositionMessage(msg: Record<string, unknown>, productId: number | null, symbol: string | null): number | null {
  const p = (msg.position && typeof msg.position === 'object' ? msg.position : msg) as Record<string, unknown>;
  const pid = num(p.product_id);
  const sym = typeof p.product_symbol === 'string' ? p.product_symbol : typeof p.symbol === 'string' ? p.symbol : typeof msg.sy === 'string' ? msg.sy : null;
  if (productId !== null && pid !== null && pid !== productId) return null;
  if (symbol !== null && sym !== null && sym !== symbol && pid === null) return null;
  return num(p.size);
}

/** A fill from the private `v2/user_trades` channel. `c` is the client order id of the order that traded. */
export function parseUserTrade(msg: Record<string, unknown>): { clientOrderId: string; price: number; size: number } | null {
  const c = typeof msg.c === 'string' ? msg.c : null;
  const price = num(msg.p);
  const size = num(msg.s);
  return c && price !== null && size !== null && size > 0 ? { clientOrderId: c, price, size } : null;
}
