import {
  DEFAULT_PRODUCT_SYMBOL,
  DEFAULT_PUBLIC_WS_URL,
  DEFAULT_WS_URL,
} from '@shared/constants';
import { signRequest } from '@delta/authentication';
import type { ApiCredentials, DeltaStreamEvent, StreamStatus } from '@shared/types';

type Listener = (event: DeltaStreamEvent) => void;

export class WebSocketManager {
  private privateSocket: WebSocket | null = null;
  private publicSocket: WebSocket | null = null;
  private credentials: ApiCredentials | null = null;
  private privateAuthenticated = false;
  private manuallyDisconnected = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly lastFillSequence = new Map<string, number>();

  constructor(
    private readonly privateUrl = DEFAULT_WS_URL,
    private readonly publicUrl = DEFAULT_PUBLIC_WS_URL,
    private readonly productSymbol = DEFAULT_PRODUCT_SYMBOL,
  ) {}

  addListener(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(socket: 'private' | 'public', type: string, data: unknown): void {
    const event: DeltaStreamEvent = { socket, type, receivedAt: Date.now(), data };
    for (const listener of this.listeners) {
      try { listener(event); } catch (error) { console.error('[DeltaScalper] listener', error); }
    }
    void chrome.runtime.sendMessage({ type: 'DELTA_STREAM_EVENT', payload: event }).catch(() => undefined);
  }

  connect(creds: ApiCredentials): void {
    this.credentials = creds;
    this.manuallyDisconnected = false;
    this.clearReconnect();
    this.connectPrivate();
    this.connectPublic();
  }

  disconnect(): void {
    this.manuallyDisconnected = true;
    this.clearReconnect();
    this.stopHeartbeat();
    this.privateAuthenticated = false;
    const a = this.privateSocket;
    const b = this.publicSocket;
    this.privateSocket = null;
    this.publicSocket = null;
    a?.close();
    b?.close();
    this.emit('private', 'disconnected_by_user', {});
    this.emit('public', 'disconnected_by_user', {});
  }

  getStatus(): StreamStatus {
    return {
      privateConnected: this.privateSocket?.readyState === WebSocket.OPEN,
      publicConnected: this.publicSocket?.readyState === WebSocket.OPEN,
      privateAuthenticated: this.privateAuthenticated,
    };
  }

  private connectPrivate(): void {
    if (!this.credentials || (this.privateSocket && (this.privateSocket.readyState === WebSocket.OPEN || this.privateSocket.readyState === WebSocket.CONNECTING))) return;
    this.privateAuthenticated = false;
    const socket = new WebSocket(this.privateUrl);
    this.privateSocket = socket;
    socket.onopen = () => {
      this.emit('private', 'connected', {});
      this.startHeartbeat(socket);
      void this.authenticate(socket);
    };
    socket.onmessage = (event) => { void this.handlePrivate(socket, event.data); };
    socket.onerror = () => this.emit('private', 'socket_error', {});
    socket.onclose = (event) => {
      if (this.privateSocket === socket) this.privateSocket = null;
      this.privateAuthenticated = false;
      this.stopHeartbeat();
      this.emit('private', 'disconnected', { code: event.code, reason: event.reason });
      this.scheduleReconnect();
    };
  }

  private async authenticate(socket: WebSocket): Promise<void> {
    const creds = this.credentials;
    if (!creds || socket.readyState !== WebSocket.OPEN) return;
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = await signRequest(creds.apiSecret, `GET${timestamp}/live`);
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({
      type: 'key-auth',
      payload: { 'api-key': creds.apiKey, timestamp: Number(timestamp), signature },
    }));
  }

  private async handlePrivate(socket: WebSocket, raw: unknown): Promise<void> {
    let message: Record<string, unknown>;
    try { message = JSON.parse(String(raw)) as Record<string, unknown>; }
    catch { this.emit('private', 'invalid_message', raw); return; }
    const type = String(message.type ?? 'unknown');
    if (type === 'key-auth') {
      this.privateAuthenticated = message.success === true;
      if (this.privateAuthenticated) {
        this.reconnectAttempts = 0;
        this.emit('private', 'authenticated', message);
        this.subscribePrivate(socket);
      } else {
        this.emit('private', 'authentication_failed', message);
        socket.close();
      }
      return;
    }
    if (type === 'v2/user_trades') this.checkSequence(message);
    this.emit('private', type, message);
  }

  private subscribePrivate(socket: WebSocket): void {
    if (socket.readyState !== WebSocket.OPEN || !this.privateAuthenticated) return;
    socket.send(JSON.stringify({
      type: 'subscribe',
      payload: { channels: [
        { name: 'orders', symbols: [this.productSymbol] },
        { name: 'positions', symbols: [this.productSymbol] },
        { name: 'v2/user_trades', symbols: [this.productSymbol] },
      ] },
    }));
    this.emit('private', 'subscription_requested', { symbol: this.productSymbol });
  }

  private checkSequence(message: Record<string, unknown>): void {
    const symbol = String(message.sy ?? this.productSymbol);
    const sequence = Number(message.se);
    if (!Number.isFinite(sequence)) return;
    const previous = this.lastFillSequence.get(symbol);
    // Delta may reset per-symbol sequence after maintenance; only flag forward gaps.
    if (previous !== undefined && sequence > previous + 1 && sequence > 1) {
      this.emit('private', 'fill_sequence_gap', { symbol, previousSequence: previous, receivedSequence: sequence });
    }
    this.lastFillSequence.set(symbol, sequence);
  }

  private connectPublic(): void {
    if (this.publicSocket && (this.publicSocket.readyState === WebSocket.OPEN || this.publicSocket.readyState === WebSocket.CONNECTING)) return;
    const socket = new WebSocket(this.publicUrl);
    this.publicSocket = socket;
    socket.onopen = () => {
      this.emit('public', 'connected', {});
      socket.send(JSON.stringify({
        type: 'subscribe',
        payload: { channels: [
          { name: 'ticker', symbols: [this.productSymbol] },
          { name: 'trades', symbols: [this.productSymbol] },
        ] },
      }));
    };
    socket.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data)) as Record<string, unknown>;
        this.emit('public', String(message.type ?? 'unknown'), message);
      } catch { this.emit('public', 'invalid_message', event.data); }
    };
    socket.onerror = () => this.emit('public', 'socket_error', {});
    socket.onclose = (event) => {
      if (this.publicSocket === socket) this.publicSocket = null;
      this.emit('public', 'disconnected', { code: event.code, reason: event.reason });
      this.scheduleReconnect();
    };
  }

  private startHeartbeat(socket: WebSocket): void {
    this.stopHeartbeat();
    // Delta requires activity within 60 seconds; send WebSocket application ping every 25s.
    this.heartbeatTimer = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ping' }));
    }, 25000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private scheduleReconnect(): void {
    if (this.manuallyDisconnected || this.reconnectTimer || !this.credentials) return;
    const delay = Math.min(1000 * 2 ** this.reconnectAttempts, 30000);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manuallyDisconnected) return;
      if (!this.privateSocket) this.connectPrivate();
      if (!this.publicSocket) this.connectPublic();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }
}
