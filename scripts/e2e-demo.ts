// End-to-end test of the real engine, REST client and streams against Delta DEMO.
// Run: npx vite-node scripts/e2e-demo.ts   (needs .env.local with Demo keys)
import { readFileSync } from 'node:fs';
import { Engine } from '../src/engine/engine';
import type { KV } from '../src/engine/exchange';
import { DeltaRest } from '../src/background/rest';
import { Streams } from '../src/background/ws';
import { ENDPOINTS } from '../src/shared/constants';

const env: Record<string, string> = {};
for (const l of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const creds = { apiKey: env.DELTA_API_KEY, apiSecret: env.DELTA_API_SECRET };
const endpoints = ENDPOINTS.demo;
if (!endpoints.rest.includes('testnet')) throw new Error('Demo only');

const mem = new Map<string, unknown>();
const kv: KV = { async get(k) { return mem.get(k) as never; }, async set(k, v) { mem.set(k, v); } };
const rest = new DeltaRest({ baseUrl: () => endpoints.rest, credentials: () => creds });
const engine = new Engine({ exchange: rest, kv, onSymbol: (s) => streams.setSymbol(s, null), onProduct: (p) => streams.setProductId(p.id) });
const streams = new Streams(endpoints, () => creds, {
  onTick: (p) => engine.onTick({ ltp: p }),
  onAlive: () => engine.onAlive(),
  onBook: (b, a) => engine.onBook(b, a),
  onOrder: (o) => engine.onOrderEvent(o),
  onPosition: (s) => engine.onPosition(s),
  onFill: (f) => engine.onFill(f),
  onConnection: (pub, priv) => engine.setConnection(pub, priv),
  onLog: () => undefined,
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail = '') => { results.push([name, ok, detail]); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
async function until(fn: () => boolean | Promise<boolean>, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(100); }
  return false;
}
const state = () => engine.getState({ locked: false, hasCredentials: true });
const rows = () => engine.activeRows();
const open = async () => rest.getOpenOrders(state().product!.id);

async function cleanup(): Promise<void> {
  const p = state().product;
  if (!p) return;
  await rest.cancelAll(p.id).catch(() => undefined);
  const pos = await rest.getPosition(p.id).catch(() => ({ size: 0, entryPrice: 0 }));
  if (pos.size !== 0) await rest.placeMarket({ productId: p.id, side: pos.size > 0 ? 'sell' : 'buy', size: Math.abs(pos.size), clientOrderId: 'cl' + Date.now().toString(36), reduceOnly: true }).catch(() => undefined);
}

async function main(): Promise<void> {
  await engine.init();
  engine.setReady(true);
  streams.start();
  await engine.setSymbol('BTCUSD', true);
  await engine.loadProduct();
  await engine.savePreset({ symbol: 'BTCUSD', riskAmount: 1, qtyMode: 'risk', fixedQty: 1, maxQtyPerEntry: 50, sl: 100, tp: 200, trail: 0, mtrail: 20, leverage: 0 });
  engine.setArmed(true);
  check('price feed and product ready', await until(() => state().publicConnected && state().ltp !== null && !!state().product), `ltp=${state().ltp} tick=${state().product?.tickSize}`);
  check('private stream authenticated', await until(() => state().privateConnected), '');
  await cleanup();
  await sleep(500);

  // 1. Single entry with protection
  let r = engine.enter('buy');
  check('entry accepted', r.ok);
  check('row protected', await until(() => rows()[0]?.state === 'protected'), `state=${rows()[0]?.state}`);
  const a = rows()[0];
  const t = a.timings;
  console.log(`      timings: click->sent ${t.sent! - t.click} ms, ->acked ${t.acked! - t.click} ms, ->filled ${t.filled! - t.click} ms, ->protected ${t.protected! - t.click} ms`);
  check('size matches risk (1 USD / (100 pts * 0.001) = 10)', a.size === 10, `size=${a.size}`);
  let orders = await open();
  const sl = orders.find((o) => o.id === a.sl?.orderId);
  const tp = orders.find((o) => o.id === a.tp?.orderId);
  check('SL on exchange at avg-100, reduce-only', !!sl && sl.reduceOnly && Math.abs(sl.stopPrice! - (a.avgPrice! - 100)) < 0.11, `avg=${a.avgPrice} sl=${sl?.stopPrice}`);
  check('TP on exchange at avg+200, reduce-only', !!tp && tp.reduceOnly && Math.abs(tp.limitPrice! - (a.avgPrice! + 200)) < 0.11, `tp=${tp?.limitPrice}`);

  // 2. Second click adds a separate row
  r = engine.enter('buy');
  check('second row protected', await until(() => rows().length === 2 && rows()[1].state === 'protected'));
  check('four protective orders on exchange', (await open()).length === 4, `n=${(await open()).length}`);
  const net = await rest.getPosition(state().product!.id);
  check('net position = 20', net.size === 20, `net=${net.size}`);

  // 3. Opposite entry blocked
  const opp = engine.enter('sell');
  check('opposite entry blocked', !opp.ok, opp.ok ? '' : opp.reason);

  // 4. Stepper edit
  const before = rows()[1].sl!.price;
  engine.editLevel(rows()[1].id, 'sl', 1);
  await sleep(1200);
  const slOrd = (await open()).find((o) => o.id === rows()[1].sl!.orderId);
  check('SL step edit reached the exchange', !!slOrd && Math.abs(slOrd.stopPrice! - (before + 0.1)) < 0.001, `from ${before} to ${slOrd?.stopPrice}`);

  // 5. Manual trail on latest row only
  const b0 = rows()[0].sl!.price;
  engine.manualTrail(true);
  await sleep(1500);
  const sl1 = (await open()).find((o) => o.id === rows()[1].sl!.orderId)!;
  const sl0 = (await open()).find((o) => o.id === rows()[0].sl!.orderId)!;
  check('Shift+T moved only the latest row', sl1.stopPrice! > before + 50 && Math.abs(sl0.stopPrice! - b0) < 0.001, `row1 SL ${sl1.stopPrice} (ltp ${state().ltp}), row0 SL ${sl0.stopPrice}`);

  // 5b. A line dragged on Delta's chart edits the order outside the panel
  await sleep(2200);
  const dragged = rows()[1];
  const newSl = Number((dragged.sl!.price - 30).toFixed(1));
  const newTp = Number((dragged.tp!.price + 40).toFixed(1));
  await rest.editOrder({ orderId: dragged.sl!.orderId!, productId: dragged.productId, stopPrice: newSl.toFixed(1) });
  await rest.editOrder({ orderId: dragged.tp!.orderId!, productId: dragged.productId, limitPrice: newTp.toFixed(1) });
  check('panel follows SL line moved outside the panel', await until(() => Math.abs(dragged.sl!.price - newSl) < 0.001, 5000), `panel SL ${dragged.sl!.price}, exchange SL ${newSl}`);
  check('panel follows TP line moved outside the panel', await until(() => Math.abs(dragged.tp!.price - newTp) < 0.001, 5000), `panel TP ${dragged.tp!.price}, exchange TP ${newTp}`);

  // 6. Close first row; second row must keep SL and TP (take-profit trimming)
  const keep = rows()[1];
  await engine.closeFirst();
  await sleep(2500);
  orders = await open();
  check('one row left', rows().length === 1);
  check('remaining row still has its stop-loss', orders.some((o) => o.id === keep.sl!.orderId));
  check('remaining row still has a take-profit', orders.some((o) => o.reduceOnly && o.limitPrice !== undefined && o.size === keep.size), `open=${orders.length}`);
  check('net position = 10', (await rest.getPosition(state().product!.id)).size === 10);

  // 7. Close all
  const ca = await engine.closeAll();
  await sleep(1500);
  check('close all ok', ca.ok);
  check('flat and no orders left', (await rest.getPosition(state().product!.id)).size === 0 && (await open()).length === 0);

  // 8. Reverse
  engine.enter('sell');
  await until(() => rows()[0]?.state === 'protected');
  await engine.reverse();
  await until(() => rows()[0]?.state === 'protected' && rows()[0].side === 'buy', 12000);
  check('reverse opened the opposite side', rows()[0]?.side === 'buy', `side=${rows()[0]?.side}`);
  check('reverse net position = +10', (await rest.getPosition(state().product!.id)).size === 10);
  await engine.closeAll();
  await sleep(1500);

  // 9. Auto trail with a tight distance (live price movement needed)
  await engine.savePreset({ symbol: 'BTCUSD', riskAmount: 1, qtyMode: 'risk', fixedQty: 1, maxQtyPerEntry: 50, sl: 100, tp: 0, trail: 3, mtrail: 20, leverage: 0 });
  engine.enter('buy');
  await until(() => rows()[0]?.state === 'protected');
  const row = rows()[0];
  const startSl = row.sl!.price;
  const moved = await until(() => row.sl!.confirmed !== undefined && row.sl!.confirmed > startSl + 1, 40000);
  const live = (await open()).find((o) => o.id === row.sl!.orderId);
  console.log(`      trail: avg ${row.avgPrice}, start SL ${startSl}, now SL ${live?.stopPrice}, ltp ${state().ltp}`);
  check('auto trail moved the SL on the exchange (needs price movement)', moved && !!live && live.stopPrice! > startSl + 1, moved ? '' : 'price did not move 3+ points in 40s, rerun');
  await engine.closeAll();
  await sleep(1500);

  const alerts = state().alerts.filter((x) => x.level === 'critical');
  check('no critical alerts raised', alerts.length === 0, alerts.map((x) => x.text).join(' | '));
}

main()
  .catch((e) => { console.error('E2E crashed:', e); results.push(['crash', false, String(e)]); })
  .finally(async () => {
    await cleanup();
    const p = state().product;
    const pos = p ? await rest.getPosition(p.id) : { size: 0 };
    console.log(`\nfinal: position ${pos.size}, open orders ${p ? (await rest.getOpenOrders(p.id)).length : 0}`);
    const failed = results.filter((x) => !x[1]);
    console.log(`${results.length - failed.length}/${results.length} checks passed`);
    streams.stop();
    process.exit(failed.length ? 1 : 0);
  });
