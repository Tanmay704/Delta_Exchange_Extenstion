// Phase 0 spikes. Usage: node scripts/spikes/spikes.mjs <s1|s2|s3|s4|cleanup>
// DEMO ONLY. Places real orders on the Demo account with the smallest size (1 contract).
import { api, getProduct, pick, ORDER_FIELDS, openPrivateWs, subscribe, sleep, PUBLIC_WS, SYMBOL } from './lib.mjs';

const which = process.argv[2];
const cid = (p) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`.slice(0, 32);
const show = (label, order) => console.log(label, JSON.stringify(pick(order ?? {}, ORDER_FIELDS)));

async function position(productId) {
  const r = await api('GET', `/v2/positions?product_id=${productId}`, undefined, { quiet: true });
  return r.json.result;
}
async function openOrders(productId) {
  const r = await api('GET', `/v2/orders?product_ids=${productId}&states=open,pending`, undefined, { quiet: true });
  return r.json.result ?? [];
}

async function cleanup(product) {
  console.log('--- cleanup');
  await api('DELETE', '/v2/orders/all', { product_id: product.id, cancel_limit_orders: true, cancel_stop_orders: true, cancel_reduce_only_orders: true });
  const pos = await position(product.id);
  const size = Number(pos?.size ?? 0);
  if (size !== 0) {
    const r = await api('POST', '/v2/orders', { product_id: product.id, side: size > 0 ? 'sell' : 'buy', size: Math.abs(size), order_type: 'market_order', reduce_only: true });
    show('close', r.json.result);
  }
  console.log('position after cleanup:', JSON.stringify(await position(product.id)));
  console.log('open orders after cleanup:', (await openOrders(product.id)).length);
}

async function s4() {
  console.log('S4: signed GET round trips (ms)');
  const times = [];
  for (let i = 0; i < 10; i++) { const r = await api('GET', '/v2/wallet/balances', undefined, { quiet: true }); times.push(r.ms); await sleep(200); }
  console.log(times.join(', '), '| median', times.sort((a, b) => a - b)[5]);
}

async function s3() {
  console.log('S3: capture public channels for 8 seconds');
  const ws = new WebSocket(PUBLIC_WS);
  const seen = {};
  await new Promise((res) => {
    ws.onopen = () => {
      subscribe(ws, [{ name: 'trades', symbols: [SYMBOL] }, { name: 'ob_l1', symbols: [SYMBOL] }, { name: 'mark_price', symbols: [`MARK:${SYMBOL}`] }, { name: 'ticker', symbols: [SYMBOL] }]);
      setTimeout(res, 8000);
    };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      const k = m.type;
      seen[k] = (seen[k] ?? 0) + 1;
      if (seen[k] <= 2) console.log(k, JSON.stringify(m).slice(0, 400));
    };
  });
  ws.close();
  console.log('message counts:', seen);
}

async function s2(product) {
  console.log('S2: market order response and fill timing');
  const { ws, events } = await openPrivateWs();
  subscribe(ws, [{ name: 'v2/user_trades', symbols: [SYMBOL] }, { name: 'orders', symbols: [SYMBOL] }, { name: 'positions', symbols: [SYMBOL] }]);
  await sleep(1000);
  events.length = 0;
  const clientId = cid('s2');
  const t0 = performance.now();
  const r = await api('POST', '/v2/orders', { product_id: product.id, side: 'buy', size: 1, order_type: 'market_order', client_order_id: clientId });
  const tAck = performance.now() - t0;
  show('response', r.json.result);
  console.log('response arrived after', Math.round(tAck), 'ms');
  await sleep(2500);
  for (const e of events) console.log(`ws +${Math.round(e.t - t0)} ms`, e.msg.type, JSON.stringify(e.msg).slice(0, 300));
  const lookup = await api('GET', `/v2/orders/client_order_id/${clientId}`);
  show('lookup by client id', lookup.json.result);
  ws.close();
}

async function s1(product) {
  console.log('S1: several reduce-only orders on one net position');
  const mk = async () => api('POST', '/v2/orders', { product_id: product.id, side: 'buy', size: 1, order_type: 'market_order', client_order_id: cid('s1e') });
  const e1 = await mk(); show('entry 1', e1.json.result);
  const e2 = await mk(); show('entry 2', e2.json.result);
  const avg = Number(e2.json.result?.average_fill_price ?? e1.json.result?.average_fill_price);
  console.log('position:', JSON.stringify(await position(product.id)));
  const tick = Number(product.tick_size);
  const round = (p) => (Math.round(p / tick) * tick).toFixed(String(product.tick_size).split('.')[1]?.length ?? 0);
  const sl = (dist, c) => api('POST', '/v2/orders', { product_id: product.id, side: 'sell', size: 1, order_type: 'market_order', stop_order_type: 'stop_loss_order', stop_price: round(avg - dist), stop_trigger_method: 'last_traded_price', reduce_only: true, client_order_id: c });
  const tp = (dist, c) => api('POST', '/v2/orders', { product_id: product.id, side: 'sell', size: 1, order_type: 'limit_order', limit_price: round(avg + dist), reduce_only: true, time_in_force: 'gtc', client_order_id: c });
  const a = await sl(500, cid('s1a')); show('SL row 1', a.json.result ?? a.json);
  const b = await sl(600, cid('s1b')); show('SL row 2', b.json.result ?? b.json);
  const c = await tp(500, cid('s1c')); show('TP row 1', c.json.result ?? c.json);
  const d = await tp(600, cid('s1d')); show('TP row 2', d.json.result ?? d.json);
  console.log('open orders now:', (await openOrders(product.id)).length, '(position size 2, reduce-only total size 4)');
  if (a.json.result?.id) {
    const edit = await api('PUT', '/v2/orders', { id: a.json.result.id, product_id: product.id, stop_price: round(avg - 450) });
    show('edit SL row 1', edit.json.result ?? edit.json);
  }
  console.log('--- closing row 1 only (reduce-only market 1) and watching leftover orders');
  const close = await api('POST', '/v2/orders', { product_id: product.id, side: 'sell', size: 1, order_type: 'market_order', reduce_only: true });
  show('close 1', close.json.result ?? close.json);
  await sleep(1500);
  for (const o of await openOrders(product.id)) show('  still open', o);
  console.log('position:', JSON.stringify(await position(product.id)));
  await cleanup(product);
}

async function s1b(product) {
  console.log('S1b: two rows with SL+TP each, close row 1 the way the engine does (close + cancel in parallel)');
  const tick = Number(product.tick_size);
  const dec = String(product.tick_size).split('.')[1]?.length ?? 0;
  const round = (p) => (Math.round(p / tick) * tick).toFixed(dec);
  const rows = [];
  for (let i = 0; i < 2; i++) {
    const e = await api('POST', '/v2/orders', { product_id: product.id, side: 'buy', size: 1, order_type: 'market_order', client_order_id: cid('b' + i) }, { quiet: true });
    const avg = Number(e.json.result.average_fill_price);
    const [sl, tp] = await Promise.all([
      api('POST', '/v2/orders', { product_id: product.id, side: 'sell', size: 1, order_type: 'market_order', stop_order_type: 'stop_loss_order', stop_price: round(avg - 500), stop_trigger_method: 'last_traded_price', reduce_only: true, client_order_id: cid('sl' + i) }, { quiet: true }),
      api('POST', '/v2/orders', { product_id: product.id, side: 'sell', size: 1, order_type: 'limit_order', limit_price: round(avg + 500 + i * 10), reduce_only: true, time_in_force: 'gtc', client_order_id: cid('tp' + i) }, { quiet: true }),
    ]);
    rows.push({ sl: sl.json.result?.id, tp: tp.json.result?.id });
  }
  console.log('rows', JSON.stringify(rows), 'position', JSON.stringify(await position(product.id)));
  const t0 = performance.now();
  const res = await Promise.all([
    api('POST', '/v2/orders', { product_id: product.id, side: 'sell', size: 1, order_type: 'market_order', reduce_only: true, client_order_id: cid('cl') }),
    api('DELETE', '/v2/orders', { id: rows[0].sl, product_id: product.id }),
    api('DELETE', '/v2/orders', { id: rows[0].tp, product_id: product.id }),
  ]);
  console.log('parallel close+cancel took', Math.round(performance.now() - t0), 'ms; statuses', res.map((r) => r.status).join(','));
  await sleep(1500);
  for (const [name, id] of [['row1 SL', rows[0].sl], ['row1 TP', rows[0].tp], ['row2 SL', rows[1].sl], ['row2 TP', rows[1].tp]]) {
    const r = await api('GET', `/v2/orders/${id}`, undefined, { quiet: true });
    const o = r.json.result ?? {};
    console.log(name, o.state, 'reason=' + o.cancellation_reason);
  }
  console.log('position', JSON.stringify(await position(product.id)));
  await cleanup(product);
}

const product = await getProduct();
console.log('product', JSON.stringify(pick(product, ['id', 'symbol', 'tick_size', 'contract_value', 'contract_type', 'contract_unit_currency', 'settling_asset', 'default_leverage'])));
if (which === 's1') await s1(product);
else if (which === 's1b') await s1b(product);
else if (which === 's2') { await s2(product); await cleanup(product); }
else if (which === 's3') await s3();
else if (which === 's4') await s4();
else if (which === 'cleanup') await cleanup(product);
else console.log('Usage: node scripts/spikes/spikes.mjs <s1|s2|s3|s4|cleanup>');
process.exit(0);
