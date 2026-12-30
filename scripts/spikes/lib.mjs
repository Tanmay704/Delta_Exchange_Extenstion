// Shared helpers for the Phase 0 spike scripts. DEMO ONLY.
// Credentials come from .env.local (git-ignored). They are never printed.
import { readFileSync, existsSync } from 'node:fs';
import { createHmac } from 'node:crypto';

function loadEnv() {
  const file = new URL('../../.env.local', import.meta.url);
  if (!existsSync(file)) {
    console.error('Missing .env.local. Create it with DELTA_API_KEY=... and DELTA_API_SECRET=... (Demo keys only).');
    process.exit(1);
  }
  const env = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

const env = loadEnv();
export const API_KEY = env.DELTA_API_KEY;
export const API_SECRET = env.DELTA_API_SECRET;
export const REST = env.DELTA_REST_URL || 'https://cdn-ind.testnet.deltaex.org';
export const PRIVATE_WS = env.DELTA_PRIVATE_WS || 'wss://socket-ind.testnet.deltaex.org';
export const PUBLIC_WS = env.DELTA_PUBLIC_WS || 'wss://socket-ind-pub.testnet.deltaex.org';
export const SYMBOL = env.DELTA_SYMBOL || 'BTCUSD';

if (!API_KEY || !API_SECRET) { console.error('DELTA_API_KEY / DELTA_API_SECRET missing in .env.local'); process.exit(1); }
if (!REST.includes('testnet')) { console.error('Refusing to run: REST URL is not a testnet host. Spikes are Demo only.'); process.exit(1); }

export const sign = (message) => createHmac('sha256', API_SECRET).update(message).digest('hex');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function api(method, path, body, { quiet = false } = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const [pathOnly, query = ''] = path.split('?');
  const signature = sign(method + timestamp + pathOnly + (query ? `?${query}` : '') + payload);
  const started = performance.now();
  const res = await fetch(REST + path, {
    method,
    headers: { 'api-key': API_KEY, timestamp, signature, 'Content-Type': 'application/json', 'User-Agent': 'delta-scalper-spike' },
    body: payload || undefined,
  });
  const ms = Math.round(performance.now() - started);
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!quiet) console.log(`${method} ${pathOnly} -> HTTP ${res.status} in ${ms} ms`);
  return { status: res.status, ms, json, headers: res.headers };
}

export async function getProduct(symbol = SYMBOL) {
  const r = await api('GET', `/v2/products/${symbol}`, undefined, { quiet: true });
  if (!r.json.success) throw new Error('Product lookup failed: ' + JSON.stringify(r.json));
  return r.json.result;
}

export const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
export const ORDER_FIELDS = ['id', 'state', 'side', 'size', 'unfilled_size', 'order_type', 'stop_order_type', 'stop_price', 'limit_price', 'reduce_only', 'average_fill_price', 'client_order_id', 'stop_trigger_method', 'cancellation_reason'];

export function openPrivateWs() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(PRIVATE_WS);
    const events = [];
    ws.onopen = () => {
      const timestamp = String(Math.floor(Date.now() / 1000));
      ws.send(JSON.stringify({ type: 'key-auth', payload: { 'api-key': API_KEY, timestamp: Number(timestamp), signature: sign('GET' + timestamp + '/live') } }));
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'key-auth') {
        if (msg.success) resolve({ ws, events });
        else reject(new Error('WS auth failed: ' + JSON.stringify(msg)));
        return;
      }
      events.push({ t: performance.now(), msg });
    };
    ws.onerror = () => reject(new Error('WS error'));
  });
}

export function subscribe(ws, channels) {
  ws.send(JSON.stringify({ type: 'subscribe', payload: { channels } }));
}
