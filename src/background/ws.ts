import type { EnvEndpoints } from '@shared/constants';
import type { OrderInfo } from '@shared/types';
import { redact } from '../core/redact';
import type { Credentials } from './rest';
import { parseBook, parseOrderMessage, parsePositionMessage, parseTradePrice, parseUserTrade } from './stream-parse';

export interface StreamHandlers {
  onTick(price: number): void;
  onAlive(): void;
  onBook(bid: number, ask: number): void;
  onOrder(o: OrderInfo): void;
  onPosition(size: number): void;
  onFill(f: { clientOrderId: string; price: number; size: number }): void;
  onConnection(pub: boolean, priv: boolean): void;
  onLog(kind: string, detail: string): void;
}

const PING_MS = 20_000;
const SILENT_MS = 15_000;

/** Public price feed and private order feed with heartbeat, silence detection and backoff reconnect. */
export class Streams {
  private pub: WebSocket | null = null;
  private priv: WebSocket | null = null;
  private pubAlive = 0;
  private privAlive = 0;
  private privAuthed = false;
  private attempts = { pub: 0, priv: 0 };
  private timers: Array<ReturnType<typeof setTimeout>> = [];
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private stopped = true;
  private symbol: string | null = null;
  private productId: number | null = null;
  private seenTrade = false;
  private lastBook: { bid: number; ask: number } | null = null;

  constructor(private endpoints: EnvEndpoints, private creds: () => Credentials | null, private h: StreamHandlers) {}

  start(): void {
    this.stopped = false;
    this.connectPublic();
    this.connectPrivate();
    if (!this.watchdog) this.watchdog = setInterval(() => this.check(), 5000);
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    this.pub?.close();
    this.priv?.close();
    this.pub = null;
    this.priv = null;
    this.privAuthed = false;
    this.h.onConnection(false, false);
  }

  setEndpoints(e: EnvEndpoints): void {
    this.endpoints = e;
  }

  isRunning(): boolean {
    return !this.stopped;
  }

  setSymbol(symbol: string, productId: number | null): void {
    const old = this.symbol;
    this.symbol = symbol;
    this.productId = productId;
    this.seenTrade = false;
    this.lastBook = null;
    if (old && old !== symbol) {
      this.send(this.pub, { type: 'unsubscribe', payload: { channels: [{ name: 'trades', symbols: [old] }, { name: 'ob_l1', symbols: [old] }] } });
      this.send(this.priv, { type: 'unsubscribe', payload: { channels: this.privChannels(old) } });
    }
    this.subscribePublic();
    this.subscribePrivate();
  }

  setProductId(id: number): void {
    this.productId = id;
  }

  // ------------------------------------------------------------------ public

  private connectPublic(): void {
    if (this.stopped || this.pub) return;
    const ws = new WebSocket(this.endpoints.publicWs);
    this.pub = ws;
    ws.onopen = () => {
      this.pubAlive = Date.now();
      this.attempts.pub = 0;
      this.subscribePublic();
      this.emitConn();
    };
    ws.onmessage = (ev) => {
      this.pubAlive = Date.now();
      this.h.onAlive();
      let m: Record<string, unknown>;
      try { m = JSON.parse(String(ev.data)); } catch { return; }
      if (m.type === 'trades' || m.type === 'all_trades') {
        const sym = typeof m.sy === 'string' ? m.sy : typeof m.symbol === 'string' ? m.symbol : null;
        if (sym && this.symbol && sym !== this.symbol) return;
        const p = parseTradePrice(m);
        if (p !== null) { this.seenTrade = true; this.h.onTick(p); }
      } else if (m.type === 'ob_l1') {
        if (typeof m.sy === 'string' && this.symbol && m.sy !== this.symbol) return;
        const b = parseBook(m);
        if (b) {
          this.lastBook = b;
          this.h.onBook(b.bid, b.ask);
          // Until a real trade is seen, use the mid price so the UI is not blank. Trades take over afterwards.
          if (!this.seenTrade) this.h.onTick((b.bid + b.ask) / 2);
        }
      }
    };
    ws.onclose = () => { this.pub = null; this.emitConn(); this.retry('pub'); };
    ws.onerror = () => this.h.onLog('ws', 'public socket error');
  }

  private subscribePublic(): void {
    if (!this.symbol) return;
    this.send(this.pub, { type: 'subscribe', payload: { channels: [{ name: 'trades', symbols: [this.symbol] }, { name: 'ob_l1', symbols: [this.symbol] }] } });
  }

  // ------------------------------------------------------------------ private

  private connectPrivate(): void {
    if (this.stopped || this.priv) return;
    const ws = new WebSocket(this.endpoints.privateWs);
    this.priv = ws;
    ws.onopen = () => { this.privAlive = Date.now(); void this.auth(ws); };
    ws.onmessage = (ev) => {
      this.privAlive = Date.now();
      let m: Record<string, unknown>;
      try { m = JSON.parse(String(ev.data)); } catch { return; }
      if (m.type === 'key-auth') {
        if (m.success === true) {
          this.privAuthed = true;
          this.attempts.priv = 0;
          this.subscribePrivate();
          this.emitConn();
        } else {
          this.h.onLog('error', redact(`private stream auth failed: ${JSON.stringify(m).slice(0, 200)}`, this.secrets()));
          ws.close();
        }
        return;
      }
      if (m.type === 'orders') {
        const o = parseOrderMessage(m);
        if (o) this.h.onOrder(o);
      } else if (m.type === 'v2/user_trades') {
        const f = parseUserTrade(m);
        if (f) this.h.onFill(f);
      } else if (m.type === 'positions') {
        const size = parsePositionMessage(m, this.productId, this.symbol);
        if (size !== null) this.h.onPosition(size);
      }
    };
    ws.onclose = () => { this.priv = null; this.privAuthed = false; this.emitConn(); this.retry('priv'); };
    ws.onerror = () => this.h.onLog('ws', 'private socket error');
  }

  private async auth(ws: WebSocket): Promise<void> {
    const c = this.creds();
    if (!c || ws.readyState !== WebSocket.OPEN) return;
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(c.apiSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`GET${timestamp}/live`));
    const signature = Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'key-auth', payload: { 'api-key': c.apiKey, timestamp: Number(timestamp), signature } }));
    }
  }

  private privChannels(symbol: string) {
    return [{ name: 'orders', symbols: [symbol] }, { name: 'positions', symbols: [symbol] }, { name: 'v2/user_trades', symbols: [symbol] }];
  }

  private subscribePrivate(): void {
    if (!this.symbol || !this.privAuthed) return;
    this.send(this.priv, { type: 'subscribe', payload: { channels: this.privChannels(this.symbol) } });
  }

  // ------------------------------------------------------------------ shared

  private send(ws: WebSocket | null, msg: unknown): void {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  private emitConn(): void {
    this.h.onConnection(this.pub?.readyState === WebSocket.OPEN, this.priv?.readyState === WebSocket.OPEN && this.privAuthed);
  }

  private check(): void {
    const now = Date.now();
    // Pings keep the connection and the service worker alive.
    if (this.pub?.readyState === WebSocket.OPEN) this.send(this.pub, { type: 'ping' });
    if (this.priv?.readyState === WebSocket.OPEN) this.send(this.priv, { type: 'ping' });
    if (this.pub && now - this.pubAlive > SILENT_MS) { this.h.onLog('ws', 'public feed silent, reconnecting'); this.pub.close(); }
    if (this.priv && now - this.privAlive > SILENT_MS * 4) { this.h.onLog('ws', 'private feed silent, reconnecting'); this.priv.close(); }
  }

  private retry(which: 'pub' | 'priv'): void {
    if (this.stopped) return;
    const delay = Math.min(500 * 2 ** this.attempts[which], 15_000);
    this.attempts[which] += 1;
    this.timers.push(setTimeout(() => (which === 'pub' ? this.connectPublic() : this.connectPrivate()), delay));
  }

  private secrets(): string[] {
    const c = this.creds();
    return c ? [c.apiKey, c.apiSecret] : [];
  }
}

export { PING_MS };
