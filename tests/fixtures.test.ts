import { describe, expect, it } from 'vitest';
import samples from './fixtures/ws-samples.json';
import { parseOrderMessage, parsePositionMessage, parseUserTrade } from '../src/background/stream-parse';

type Msg = Record<string, unknown>;

// Real messages captured from the Delta Demo private stream.
describe('real Delta stream messages', () => {
  const msgs = samples as Msg[];
  it('parses every orders message with id, state and client id', () => {
    const orders = msgs.filter((m) => m.type === 'orders');
    expect(orders.length).toBeGreaterThan(3);
    for (const m of orders) {
      const o = parseOrderMessage(m)!;
      expect(o.id).toBeGreaterThan(0);
      expect(o.state).toBeTruthy();
    }
    const filled = parseOrderMessage(orders.find((m) => m.state === 'closed' && m.client_order_id)!)!;
    expect(filled.unfilledSize).toBe(0);
    expect(filled.averageFillPrice).toBeGreaterThan(0);
    const stop = parseOrderMessage(orders.find((m) => m.stop_order_type === 'stop_loss_order')!)!;
    expect(stop).toMatchObject({ state: 'pending', reduceOnly: true, stopOrderType: 'stop_loss_order' });
    expect(parseOrderMessage(orders.find((m) => m.state === 'cancelled')!)!.cancellationReason).toBe('cancelled_by_user');
  });
  it('parses fills and positions', () => {
    const trades = msgs.filter((m) => m.type === 'v2/user_trades');
    expect(parseUserTrade(trades[0])).toMatchObject({ size: 1 });
    expect(parseUserTrade(trades[0])!.clientOrderId).toBeTruthy();
    expect(parseUserTrade(trades[1])).toBeNull(); // order without a client id
    const pos = msgs.filter((m) => m.type === 'positions');
    expect(pos.map((m) => parsePositionMessage(m, 84, 'BTCUSD'))).toEqual([1, 0]);
    expect(parsePositionMessage(pos[0], 99, 'BTCUSD')).toBeNull();
  });
});
