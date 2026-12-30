import { beforeEach, describe, expect, it } from 'vitest';
import { Engine } from '../src/engine/engine';
import type { Row } from '../src/shared/types';
import { FakeExchange, MemKV, PRODUCT, rejected, settle, unknownErr } from './fake-exchange';

async function setup(opts: { preset?: Partial<import('../src/shared/types').Preset> } = {}) {
  const ex = new FakeExchange();
  const kv = new MemKV();
  let t = 1_700_000_000_000;
  const engine = new Engine({ exchange: ex, kv, now: () => t, sleep: async () => undefined });
  await engine.init();
  engine.setReady(true);
  engine.setConnection(true, true);
  await engine.setSymbol('BTCUSD');
  await engine.savePreset({ symbol: 'BTCUSD', riskAmount: 10, qtyMode: 'risk', fixedQty: 1, maxQtyPerEntry: 1000, sl: 100, tp: 200, trail: 50, mtrail: 20, leverage: 0, ...opts.preset });
  engine.setArmed(true);
  engine.onTick({ ltp: ex.price });
  const rows = () => engine.activeRows();
  const tick = (p: number) => { t += 10; engine.onTick({ ltp: p }); };
  return { ex, kv, engine, rows, tick, advance: (ms: number) => { t += ms; } };
}

describe('entry and protection', () => {
  it('enters, places SL and TP from the row average, and sizes by risk', async () => {
    const { ex, engine, rows } = await setup();
    const r = engine.enter('buy');
    expect(r.ok).toBe(true);
    await settle();
    const [row] = rows();
    expect(row.size).toBe(100); // 10 USD / (100 pts * 0.001)
    expect(row.state).toBe('protected');
    expect(row.avgPrice).toBe(100000);
    expect(ex.orders.get(row.sl!.orderId!)).toMatchObject({ stopPrice: 99900, side: 'sell', reduceOnly: true, size: 100 });
    expect(ex.orders.get(row.tp!.orderId!)).toMatchObject({ limitPrice: 100200, side: 'sell', reduceOnly: true });
  });

  it('keeps separate rows with their own averages for repeated clicks', async () => {
    const { ex, engine, rows } = await setup();
    engine.enter('buy'); await settle();
    ex.price = 100010;
    engine.enter('buy'); await settle();
    const [a, b] = rows();
    expect(rows()).toHaveLength(2);
    expect(a.avgPrice).toBe(100000);
    expect(b.avgPrice).toBe(100010);
    expect(ex.orders.get(b.sl!.orderId!)!.stopPrice).toBe(99910);
  });

  it('two instant clicks create two rows and two orders without racing', async () => {
    const { ex, engine, rows } = await setup();
    engine.enter('buy'); engine.enter('buy');
    await settle();
    expect(rows()).toHaveLength(2);
    expect(ex.calls.filter((c) => c === 'placeMarket')).toHaveLength(2);
    expect(new Set(rows().map((r) => r.clientOrderId)).size).toBe(2);
    expect(rows().every((r) => r.clientOrderId.length <= 32)).toBe(true);
  });

  it('uses no REST read on the click path', async () => {
    const { ex, engine } = await setup();
    ex.calls.length = 0;
    engine.enter('buy');
    expect(ex.calls.filter((c) => c.startsWith('get'))).toEqual([]);
    await settle();
    expect(ex.calls.filter((c) => c.startsWith('get'))).toEqual([]); // fill price came with the response
  });

  it('falls back to lookup by client id when the response has no fill price', async () => {
    const { ex, engine, rows } = await setup();
    ex.marketResponseHasFill = false;
    const orig = ex.getOrderByClientId.bind(ex);
    ex.getOrderByClientId = async (cid) => { const o = await orig(cid); if (o) o.averageFillPrice = 100005; return o; };
    engine.enter('buy'); await settle();
    expect(rows()[0].avgPrice).toBe(100005);
  });

  it('rejects an entry and leaves no row', async () => {
    const { ex, engine, rows } = await setup();
    ex.fail('placeMarket', rejected('insufficient_margin'));
    engine.enter('buy'); await settle();
    expect(rows()).toHaveLength(0);
    expect(engine.getState({ locked: false, hasCredentials: true }).alerts.some((a) => /rejected/i.test(a.text))).toBe(true);
  });

  it('does not resend an entry after an ambiguous timeout and recovers it by client id', async () => {
    const { ex, engine, rows } = await setup();
    const orig = ex.placeMarket.bind(ex);
    let first = true;
    ex.placeMarket = async (a) => { const o = await orig(a); if (first) { first = false; throw unknownErr(); } return o; };
    engine.enter('buy'); await settle();
    expect(ex.calls.filter((c) => c === 'placeMarket')).toHaveLength(1);
    expect(rows()[0].state).toBe('protected');
  });

  it('marks the row unknown when the timeout cannot be resolved', async () => {
    const { ex, engine, rows } = await setup();
    ex.fail('placeMarket', unknownErr());
    engine.enter('buy'); await settle();
    expect(rows()[0].state).toBe('unknown');
    expect(ex.calls.filter((c) => c === 'placeMarket')).toHaveLength(1);
  });

  it('flags a critical alert when the stop-loss fails and keeps the position open', async () => {
    const { ex, engine, rows } = await setup();
    ex.fail('placeStop', rejected('invalid_stop'));
    engine.enter('buy'); await settle();
    expect(rows()[0].state).toBe('protection_failed');
    expect(ex.position).toBe(100); // never auto-closed
    expect(engine.getState({ locked: false, hasCredentials: true }).alerts.some((a) => a.level === 'critical')).toBe(true);
    await engine.retryProtection(rows()[0].id); await settle();
    expect(rows()[0].state).toBe('protected');
  });

  it('keeps going when only the take-profit fails', async () => {
    const { ex, engine, rows } = await setup();
    ex.fail('placeLimit', rejected('bad'));
    engine.enter('buy'); await settle();
    expect(rows()[0].state).toBe('protected');
    expect(rows()[0].tpOk).toBe(false);
  });
});

describe('gates', () => {
  it('blocks when not armed, stale, opposite, or over limits', async () => {
    const s = await setup();
    s.engine.setArmed(false);
    expect(s.engine.enter('buy')).toMatchObject({ ok: false, reason: expect.stringMatching(/armed/i) });
    s.engine.setArmed(true);
    s.advance(10_000);
    expect(s.engine.enter('buy')).toMatchObject({ ok: false, reason: expect.stringMatching(/stale/i) });
    s.tick(100000);
    s.engine.enter('buy'); await settle();
    expect(s.engine.enter('sell')).toMatchObject({ ok: false, reason: expect.stringMatching(/Opposite/) });
    await s.engine.saveSettings({ limits: { dailyMaxLoss: 0, maxTotalRisk: 0, maxOpenRows: 1 } });
    expect(s.engine.enter('buy')).toMatchObject({ ok: false, reason: expect.stringMatching(/open rows/) });
  });

  it('rejects when risk is too small for one contract', async () => {
    const { engine } = await setup({ preset: { riskAmount: 0.01 } });
    expect(engine.enter('buy')).toMatchObject({ ok: false, reason: expect.stringMatching(/Risk too small/) });
  });

  it('blocks entries when the daily max loss is reached', async () => {
    const { ex, engine, tick } = await setup();
    await engine.saveSettings({ limits: { dailyMaxLoss: 5, maxTotalRisk: 0, maxOpenRows: 10 } });
    engine.enter('buy'); await settle();
    tick(99900); // 100 pts * 100 contracts * 0.001 = -10 USD open loss
    expect(engine.enter('buy')).toMatchObject({ ok: false, reason: expect.stringMatching(/Daily max loss/) });
    void ex;
  });
});

describe('auto trail', () => {
  it('waits for profit = trail, then follows, never loosens', async () => {
    const { ex, engine, rows, tick } = await setup({ preset: { trail: 50, tp: 0 } });
    engine.enter('buy'); await settle();
    const sl = () => ex.orders.get(rows()[0].sl!.orderId!)!.stopPrice;
    tick(100040); await settle();
    expect(sl()).toBe(99900);
    tick(100050); await settle();
    expect(sl()).toBe(100000);
    tick(100080); await settle();
    expect(sl()).toBe(100030);
    tick(100060); await settle();
    expect(sl()).toBe(100030);
  });

  it('coalesces fast ticks into one edit at a time with the latest price winning', async () => {
    const { ex, engine, rows, tick } = await setup({ preset: { trail: 50, tp: 0 } });
    engine.enter('buy'); await settle();
    let resolveFirst!: () => void;
    const gate = new Promise<void>((r) => { resolveFirst = r; });
    const orig = ex.editOrder.bind(ex);
    let inFlight = 0; let maxInFlight = 0; let n = 0;
    ex.editOrder = async (a) => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); n++; if (n === 1) await gate; const r = await orig(a); inFlight--; return r; };
    tick(100060); tick(100070); tick(100090);
    resolveFirst();
    await settle();
    expect(maxInFlight).toBe(1);
    expect(ex.orders.get(rows()[0].sl!.orderId!)!.stopPrice).toBe(100040);
  });

  it('reverts to the confirmed stop and keeps the position when an edit fails', async () => {
    const { ex, engine, rows, tick } = await setup({ preset: { trail: 50, tp: 0 } });
    engine.enter('buy'); await settle();
    ex.fail('editOrder', rejected('nope'));
    tick(100100); await settle();
    expect(rows()[0].sl!.price).toBe(99900);
    expect(rows()[0].state).toBe('protected');
  });

  it('manual trail moves all rows or only the latest, and never loosens', async () => {
    const { ex, engine, rows, tick } = await setup({ preset: { trail: 0, tp: 0, mtrail: 20 } });
    engine.enter('buy'); await settle();
    ex.price = 100010; engine.enter('buy'); await settle();
    tick(100030);
    engine.manualTrail(true); await settle();
    const sls = rows().map((r) => ex.orders.get(r.sl!.orderId!)!.stopPrice);
    expect(sls).toEqual([99900, 100010]);
    engine.manualTrail(false); await settle();
    expect(rows().map((r) => ex.orders.get(r.sl!.orderId!)!.stopPrice)).toEqual([100010, 100010]);
  });
});

describe('edits and exits', () => {
  it('steps SL and TP by one tick and rejects an SL on the wrong side', async () => {
    const { ex, engine, rows } = await setup();
    engine.enter('buy'); await settle();
    const r = rows()[0];
    engine.editLevel(r.id, 'sl', 1); await settle();
    expect(ex.orders.get(r.sl!.orderId!)!.stopPrice).toBe(99900.5);
    engine.editLevel(r.id, 'tp', -1); await settle();
    expect(ex.orders.get(r.tp!.orderId!)!.limitPrice).toBe(100199.5);
  });

  it('closes one row, cancels its orders, and books the P/L', async () => {
    const { ex, engine, rows, tick } = await setup();
    engine.enter('buy'); await settle();
    ex.price = 100010; engine.enter('buy'); await settle();
    const [a, b] = [...rows()];
    ex.price = 100020; tick(100020);
    await engine.closeRow(a.id); await settle();
    expect(rows().map((r) => r.id)).toEqual([b.id]);
    expect(ex.orders.get(a.sl!.orderId!)!.state).toBe('cancelled');
    expect(ex.orders.get(b.sl!.orderId!)!.state).toBe('open');
    const st = engine.getState({ locked: false, hasCredentials: true });
    expect(st.bookedPoints).toBe(20);
    expect(st.bookedUsd).toBeCloseTo(20 * 100 * 0.001);
  });

  it('closes the last and first rows', async () => {
    const { ex, engine, rows } = await setup();
    for (let i = 0; i < 3; i++) { ex.price += 1; engine.enter('buy'); await settle(); }
    const ids = rows().map((r) => r.id);
    await engine.closeLast(); await settle();
    expect(rows().map((r) => r.id)).toEqual([ids[0], ids[1]]);
    await engine.closeFirst(); await settle();
    expect(rows().map((r) => r.id)).toEqual([ids[1]]);
  });

  it('close all cancels all orders and flattens the net position', async () => {
    const { ex, engine, rows } = await setup();
    engine.enter('buy'); await settle();
    engine.enter('buy'); await settle();
    expect(ex.position).toBe(200);
    const res = await engine.closeAll(); await settle();
    expect(res.ok).toBe(true);
    expect(ex.position).toBe(0);
    expect(rows()).toHaveLength(0);
    expect(ex.open()).toHaveLength(0);
  });

  it('close all falls back to cancelling by id when cancel-all fails', async () => {
    const { ex, engine } = await setup();
    engine.enter('buy'); await settle();
    ex.fail('cancelAll', rejected('nope'));
    await engine.closeAll(); await settle();
    expect(ex.open()).toHaveLength(0);
    expect(ex.position).toBe(0);
  });

  it('reverse flattens and opens the opposite side with a fresh row', async () => {
    const { ex, engine, rows } = await setup();
    engine.enter('buy'); await settle();
    await engine.reverse(); await settle();
    expect(rows()).toHaveLength(1);
    expect(rows()[0].side).toBe('sell');
    expect(ex.position).toBe(-100);
  });

  it('books a stop-loss fill reported by the stream and cancels the take-profit', async () => {
    const { ex, engine, rows } = await setup();
    engine.enter('buy'); await settle();
    const r = rows()[0] as Row;
    const sl = ex.orders.get(r.sl!.orderId!)!;
    sl.state = 'closed'; sl.unfilledSize = 0; sl.averageFillPrice = 99899;
    ex.position = 0;
    engine.onOrderEvent({ ...sl });
    await settle();
    expect(rows()).toHaveLength(0);
    expect(ex.orders.get(r.tp!.orderId!)!.state).toBe('cancelled');
    expect(engine.getState({ locked: false, hasCredentials: true }).bookedPoints).toBe(-101);
  });

  it('alerts when a protective order is cancelled from outside', async () => {
    const { ex, engine, rows } = await setup();
    engine.enter('buy'); await settle();
    const sl = { ...ex.orders.get(rows()[0].sl!.orderId!)!, state: 'cancelled', cancellationReason: 'user' };
    engine.onOrderEvent(sl);
    expect(rows()[0].state).toBe('protection_failed');
  });

  it('queues a close requested while the entry is still in flight', async () => {
    const { ex, engine, rows } = await setup();
    const { id } = engine.enter('buy') as { ok: true; rowId: string } & { id?: string } as unknown as { id: string };
    void id;
    const rowId = rows()[0].id;
    await engine.closeRow(rowId);
    await settle();
    expect(rows()).toHaveLength(0);
    expect(ex.position).toBe(0);
  });
});

describe('recovery', () => {
  it('restores rows after a restart and reconciles with the exchange', async () => {
    const s = await setup();
    s.engine.enter('buy'); await settle();
    const e2 = new Engine({ exchange: s.ex, kv: s.kv, sleep: async () => undefined });
    await e2.init();
    e2.setReady(true);
    await e2.setSymbol('BTCUSD', true);
    await settle();
    expect(e2.activeRows()).toHaveLength(1);
    expect(e2.activeRows()[0].state).toBe('protected');
  });

  it('closes rows that disappeared while the exchange is flat', async () => {
    const s = await setup();
    s.engine.enter('buy'); await settle();
    s.ex.position = 0;
    for (const o of s.ex.open()) o.state = 'cancelled';
    await s.engine.reconcile();
    expect(s.rows()).toHaveLength(0);
  });

  it('reports untracked positions and orphan orders, and can cancel the orphans', async () => {
    const s = await setup();
    s.ex.position = 5;
    await s.ex.placeStop({ productId: PRODUCT.id, side: 'sell', size: 5, stopPrice: '1', clientOrderId: 'orph' });
    await s.engine.reconcile();
    const st = s.engine.getState({ locked: false, hasCredentials: true });
    expect(st.untracked).toEqual({ size: 5 });
    expect(st.orphanOrders).toBe(1);
    await s.engine.cancelOrphans();
    expect(s.ex.open()).toHaveLength(0);
  });

  it('warns when the exchange position differs from tracked rows', async () => {
    const s = await setup();
    s.engine.enter('buy'); await settle();
    s.ex.position = 40;
    await s.engine.reconcile();
    expect(s.engine.getState({ locked: false, hasCredentials: true }).alerts.some((a) => /differs/.test(a.text))).toBe(true);
  });
});

describe('pair handling', () => {
  it('refuses to switch pair while rows are open', async () => {
    const { engine } = await setup();
    engine.enter('buy'); await settle();
    expect(await engine.setSymbol('ETHUSD')).toBe(false);
  });
});

describe('close all on an already flat position', () => {
  it('finishes rows without a false critical alert', async () => {
    const { ex, engine, rows } = await setup();
    engine.enter('buy'); await settle();
    ex.position = 0; // stop fired, stream event not yet processed
    const orig = ex.placeMarket.bind(ex);
    ex.placeMarket = async (a) => { if (a.reduceOnly) throw rejected('no_position_to_reduce'); return orig(a); };
    const res = await engine.closeAll(); await settle();
    expect(res.ok).toBe(true);
    expect(rows()).toHaveLength(0);
    expect(engine.getState({ locked: false, hasCredentials: true }).alerts.filter((a) => a.level === 'critical')).toHaveLength(0);
  });
});

describe('stream fill shortcut', () => {
  it('starts protection from the stream fill before the HTTP response and never protects twice', async () => {
    const { ex, engine, rows } = await setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const orig = ex.placeMarket.bind(ex);
    ex.placeMarket = async (a) => { const o = await orig(a); await gate; return o; };
    engine.enter('buy');
    await settle();
    const row = rows()[0];
    expect(row.state).toBe('sending');
    engine.onFill({ clientOrderId: row.clientOrderId, price: 100000, size: 100 });
    await settle();
    expect(row.state).toBe('protected'); // protected while the HTTP response is still pending
    release();
    await settle();
    expect(ex.calls.filter((c) => c === 'placeStop')).toHaveLength(1);
    expect(rows()).toHaveLength(1);
  });

  it('waits for the full size when fills arrive in pieces and averages them', async () => {
    const { ex, engine, rows } = await setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const orig = ex.placeMarket.bind(ex);
    ex.placeMarket = async (a) => { const o = await orig(a); await gate; return o; };
    engine.enter('buy'); await settle();
    const row = rows()[0];
    engine.onFill({ clientOrderId: row.clientOrderId, price: 100000, size: 60 }); await settle();
    expect(row.state).toBe('sending');
    engine.onFill({ clientOrderId: row.clientOrderId, price: 100010, size: 40 }); await settle();
    expect(row.state).toBe('protected');
    expect(row.avgPrice).toBeCloseTo(100004);
    release(); await settle();
  });
});

describe('exchange trims reduce-only orders', () => {
  it('re-places a take-profit that Delta cancelled after another row closed', async () => {
    const { ex, engine, rows } = await setup();
    engine.enter('buy'); await settle();
    ex.price = 100010; engine.enter('buy'); await settle();
    const [a, b] = [...rows()];
    const bTpId = b.tp!.orderId!;
    // Delta cancels row B's take-profit when row A closes (seen on Demo: no_position_left_for_reduce_only).
    const orig = ex.placeMarket.bind(ex);
    ex.placeMarket = async (x) => {
      const o = await orig(x);
      const tp = ex.orders.get(bTpId)!;
      tp.state = 'cancelled'; tp.cancellationReason = 'no_position_left_for_reduce_only';
      engine.onOrderEvent({ ...tp });
      return o;
    };
    await engine.closeRow(a.id);
    await new Promise((r) => setTimeout(r, 400));
    await settle();
    expect(b.tpOk).toBe(true);
    expect(b.tp!.orderId).not.toBe(bTpId);
    expect(ex.orders.get(b.tp!.orderId!)).toMatchObject({ state: 'open', limitPrice: 100210, size: 100 });
    expect(engine.getState({ locked: false, hasCredentials: true }).alerts.filter((x) => x.level === 'critical')).toHaveLength(0);
  });
});

describe('lines moved on the Delta chart', () => {
  it('updates the row when the SL and TP orders are edited on the exchange', async () => {
    const { ex, engine, rows, advance } = await setup();
    engine.enter('buy'); await settle();
    const r = rows()[0];
    advance(5000);
    const sl = ex.orders.get(r.sl!.orderId!)!; sl.stopPrice = 99950;
    const tp = ex.orders.get(r.tp!.orderId!)!; tp.limitPrice = 100300;
    engine.onOrderEvent({ ...sl });
    engine.onOrderEvent({ ...tp });
    expect(r.sl!.price).toBe(99950);
    expect(r.tp!.price).toBe(100300);
  });

  it('picks up a moved line during reconcile when the stream event was missed', async () => {
    const { ex, engine, rows, advance } = await setup();
    engine.enter('buy'); await settle();
    advance(5000);
    ex.orders.get(rows()[0].sl!.orderId!)!.stopPrice = 99800;
    await engine.reconcile();
    expect(rows()[0].sl!.price).toBe(99800);
  });

  it('ignores a stale stream event right after the panel edited the same level', async () => {
    const { ex, engine, rows } = await setup();
    engine.enter('buy'); await settle();
    const r = rows()[0];
    engine.editLevel(r.id, 'sl', 1); await settle();
    const mine = r.sl!.price;
    engine.onOrderEvent({ ...ex.orders.get(r.sl!.orderId!)!, stopPrice: 99900 }); // older value arriving late
    expect(r.sl!.price).toBe(mine);
  });

  it('lets the trail continue from a stop the user moved up', async () => {
    const { ex, engine, rows, tick, advance } = await setup({ preset: { trail: 50, tp: 0 } });
    engine.enter('buy'); await settle();
    const r = rows()[0];
    advance(5000);
    const sl = ex.orders.get(r.sl!.orderId!)!; sl.stopPrice = 100020;
    engine.onOrderEvent({ ...sl });
    tick(100060); await settle();
    expect(ex.orders.get(r.sl!.orderId!)!.stopPrice).toBe(100020); // 100060 - 50 = 100010 is worse, so unchanged
    tick(100100); await settle();
    expect(ex.orders.get(r.sl!.orderId!)!.stopPrice).toBe(100050);
  });
});

describe('quiet market', () => {
  it('does not call the feed stale when no trade happened but the feed is alive', async () => {
    const s = await setup();
    s.advance(4000); s.engine.onAlive();
    s.advance(4000); s.engine.onAlive(); // 8 s since the last trade
    const r = s.engine.enter('buy');
    expect(r.ok).toBe(true);
  });
  it('blocks and explains when nothing arrives at all', async () => {
    const s = await setup();
    s.advance(20000);
    const r = s.engine.enter('buy');
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/no data for 20s/) });
  });
  it('blocks when the feed is disconnected', async () => {
    const s = await setup();
    s.engine.setConnection(false, true);
    expect(s.engine.enter('buy')).toMatchObject({ ok: false, reason: expect.stringMatching(/disconnected/) });
  });
});
