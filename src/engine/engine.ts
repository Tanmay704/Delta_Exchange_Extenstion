import type {
  Alert, AlertLevel, CloseReason, GlobalSettings, OrderInfo, Preset, ProductMeta, RiskDay, Row, Side, UiState,
} from '@shared/types';
import { DEFAULT_SETTINGS, FILL_WAIT_MS, PROTECTION_TIMEOUT_MS, STORAGE, defaultPreset } from '@shared/constants';
import { priceString, roundToTick } from '../core/decimal';
import { computeContracts } from '../core/sizing';
import { autoTrailTarget, manualTrailTarget } from '../core/trail';
import { exitSide, protectionLevels, slIsValid, tpIsValid } from '../core/levels';
import { pointsFor, riskToStopUsd, rowOpenPoints, toUsd } from '../core/pnl';
import { dayKey, entryBlockedReason } from '../core/risk';
import { ExchangeError, type Exchange, type KV } from './exchange';
import { TradeLog } from './logger';

export interface EngineDeps {
  exchange: Exchange;
  kv: KV;
  now?: () => number;
  /** Called after any state change. The host should throttle UI pushes. */
  onChange?: () => void;
  /** Called when the active symbol changes so streams can resubscribe. */
  onSymbol?: (symbol: string) => void;
  /** Called when product metadata finished loading. */
  onProduct?: (product: ProductMeta) => void;
  /** Delay helper, replaceable in tests. */
  sleep?: (ms: number) => Promise<void>;
}

interface PlaceResult { order?: OrderInfo; error?: string }
interface Tick { ltp: number; bid: number | null; ask: number | null; at: number }

const CLOSED: ReadonlySet<string> = new Set(['closed', 'rejected']);
const FILLED_STATES: ReadonlySet<string> = new Set(['closed', 'filled']);

let idCounter = 0;
function newClientId(prefix: string, now: number): string {
  idCounter = (idCounter + 1) % 46656;
  const rnd = Math.floor(Math.random() * 1296).toString(36).padStart(2, '0');
  return `${prefix}${now.toString(36)}${idCounter.toString(36)}${rnd}`.slice(0, 32);
}

export class Engine {
  readonly log: TradeLog;
  private readonly ex: Exchange;
  private readonly kv: KV;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly changed: () => void;
  private readonly symbolHook?: (symbol: string) => void;
  private readonly productHook?: (product: ProductMeta) => void;

  settings: GlobalSettings = DEFAULT_SETTINGS;
  private presets: Record<string, Preset> = {};
  private symbol: string | null = null;
  private product: ProductMeta | null = null;
  private preset: Preset | null = null;
  private rows: Row[] = [];
  private rowSeq = 0;
  private tick: Tick | null = null;
  /** Last time anything arrived on the public feed. A quiet market can go many seconds without a trade. */
  private feedAt = 0;
  private conn = { pub: false, priv: false };
  private armed = false;
  private ready = false;
  private netSize: number | null = null;
  private risk: RiskDay = { dayKey: '', realizedUsd: 0, realizedPoints: 0 };
  private alerts: Alert[] = [];
  private lastTrade: UiState['lastTrade'];
  private untracked: { size: number } | null = null;
  private orphans = 0;
  private waiters = new Map<string, (o: OrderInfo) => void>();
  private pumping = new Set<string>();
  private retryAfter = new Map<string, number>();
  private editedAt = new Map<string, number>();
  private reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  private healTimer: ReturnType<typeof setTimeout> | null = null;
  private inflightCancels = new Set<Promise<unknown>>();

  constructor(deps: EngineDeps) {
    this.ex = deps.exchange;
    this.kv = deps.kv;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.changed = deps.onChange ?? (() => undefined);
    this.symbolHook = deps.onSymbol;
    this.productHook = deps.onProduct;
    this.log = new TradeLog(this.kv, this.now);
  }

  // ---------------------------------------------------------------- lifecycle

  async init(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...((await this.kv.get<GlobalSettings>(STORAGE.SETTINGS)) ?? {}) };
    this.settings.keys = { ...DEFAULT_SETTINGS.keys, ...this.settings.keys };
    this.settings.limits = { ...DEFAULT_SETTINGS.limits, ...this.settings.limits };
    this.presets = (await this.kv.get<Record<string, Preset>>(STORAGE.PRESETS)) ?? {};
    this.rows = ((await this.kv.get<Row[]>(STORAGE.ROWS)) ?? []).filter((r) => !CLOSED.has(r.state));
    this.rowSeq = this.rows.reduce((m, r) => Math.max(m, r.seq), 0);
    this.risk = (await this.kv.get<RiskDay>(STORAGE.RISK_DAY)) ?? { dayKey: '', realizedUsd: 0, realizedPoints: 0 };
    this.rollDay();
    await this.log.load();
    const sym = await this.kv.get<string>(STORAGE.ACTIVE_SYMBOL);
    if (this.rows[0]) await this.setSymbol(this.rows[0].symbol, true);
    else if (sym) await this.setSymbol(sym, true).catch(() => undefined);
    this.changed();
  }

  /** Host calls this once credentials are unlocked and streams are starting. */
  setReady(ready: boolean): void {
    this.ready = ready;
    this.changed();
  }

  setConnection(pub: boolean, priv: boolean): void {
    const reconnected = (pub && !this.conn.pub) || (priv && !this.conn.priv);
    this.conn = { pub, priv };
    if (!pub) this.alert('warn', 'Price feed disconnected. Entries are blocked until it returns.', undefined, 'feed');
    else this.clearAlert('feed');
    if (reconnected && this.ready) this.scheduleReconcile(300);
    this.changed();
  }

  setArmed(armed: boolean): void {
    this.armed = armed;
    this.changed();
  }

  async saveSettings(patch: Partial<GlobalSettings>): Promise<void> {
    this.settings = {
      ...this.settings,
      ...patch,
      keys: { ...this.settings.keys, ...(patch.keys ?? {}) },
      limits: { ...this.settings.limits, ...(patch.limits ?? {}) },
    };
    await this.kv.set(STORAGE.SETTINGS, this.settings);
    this.changed();
  }

  async savePreset(p: Preset): Promise<void> {
    if (!(p.sl > 0)) throw new Error('Stop-loss distance must be greater than 0.');
    if (p.tp < 0 || p.trail < 0 || p.mtrail < 0) throw new Error('Distances cannot be negative.');
    if (p.qtyMode === 'risk' && !(p.riskAmount > 0)) throw new Error('Risk amount must be greater than 0.');
    this.presets[p.symbol] = p;
    await this.kv.set(STORAGE.PRESETS, this.presets);
    if (p.symbol === this.symbol) {
      const prevLev = this.preset?.leverage;
      this.preset = p;
      if (p.leverage > 0 && p.leverage !== prevLev && this.product && this.activeRows().length === 0) {
        await this.ex.setLeverage(this.product.id, p.leverage).catch((e) => this.alert('warn', `Leverage not applied: ${errText(e)}`));
      }
    }
    this.changed();
  }

  async setSymbol(symbol: string, force = false): Promise<boolean> {
    if (symbol === this.symbol && this.product) return true;
    const open = this.activeRows();
    if (!force && open.length > 0 && open[0].symbol !== symbol) {
      this.alert('warn', `Rows are open on ${open[0].symbol}. Close them before switching to ${symbol}.`, undefined, 'switch');
      return false;
    }
    this.clearAlert('switch');
    this.symbol = symbol;
    this.product = null;
    this.tick = null;
    this.preset = this.presets[symbol] ?? defaultPreset(symbol);
    await this.kv.set(STORAGE.ACTIVE_SYMBOL, symbol);
    this.symbolHook?.(symbol);
    this.changed();
    if (this.ready) await this.loadProduct();
    return true;
  }

  /** Loads product metadata for the active symbol. Called when the pair changes or credentials unlock. */
  async loadProduct(): Promise<void> {
    if (!this.symbol) return;
    try {
      this.product = await this.ex.getProduct(this.symbol);
      this.productHook?.(this.product);
      this.clearAlert('product');
      if (this.preset && this.preset.leverage > 0 && this.activeRows().length === 0) {
        await this.ex.setLeverage(this.product.id, this.preset.leverage).catch(() => undefined);
      }
      await this.reconcile();
    } catch (e) {
      this.alert('critical', `Could not load ${this.symbol}: ${errText(e)}`, undefined, 'product');
    }
    this.changed();
  }

  // ------------------------------------------------------------ market events

  onTick(t: { ltp: number; bid?: number | null; ask?: number | null }): void {
    this.feedAt = this.now();
    this.tick = { ltp: t.ltp, bid: t.bid ?? this.tick?.bid ?? null, ask: t.ask ?? this.tick?.ask ?? null, at: this.now() };
    this.runTrail();
    this.changed();
  }

  /** Any message on the public feed (book update, trade, pong). Proves the feed is alive. */
  onAlive(): void {
    this.feedAt = this.now();
  }

  private feedStale(): boolean {
    // The book can stay silent for up to 5 seconds when nothing changes, so never judge by less than 6 seconds.
    return !this.conn.pub || this.now() - this.feedAt > Math.max(this.settings.maxTickAgeMs, 6000);
  }

  onBook(bid: number, ask: number): void {
    this.feedAt = this.now();
    if (this.tick) { this.tick.bid = bid; this.tick.ask = ask; }
  }

  onPosition(size: number): void {
    this.netSize = size;
    if (size === 0 && this.activeRows().some((r) => r.state === 'protected')) this.scheduleReconcile(1500);
    this.changed();
  }

  /**
   * A fill from the private stream. It usually arrives before the HTTP response to the entry order,
   * so protection can start earlier. The HTTP path stays as the fallback for partial or missing fills.
   */
  onFill(f: { clientOrderId: string; price: number; size: number }): void {
    const row = this.rows.find((r) => r.clientOrderId === f.clientOrderId && r.state === 'sending');
    if (!row) return;
    row.fillSize = (row.fillSize ?? 0) + f.size;
    row.fillNotional = (row.fillNotional ?? 0) + f.size * f.price;
    if (row.fillSize + 1e-9 >= row.size) {
      row.timings.acked = row.timings.acked ?? this.now();
      void this.startProtection(row, row.size, row.fillNotional / row.fillSize);
    }
  }

  /** Every order update from the private stream and from REST responses. */
  onOrderEvent(o: OrderInfo): void {
    if (o.clientOrderId) {
      const w = this.waiters.get(o.clientOrderId);
      if (w) w(o);
    }
    const row = this.rows.find((r) => this.matchesRow(r, o));
    if (!row) return;
    if (o.state === 'open' || o.state === 'pending') {
      if (row.sl?.orderId === o.id) this.adoptExternalPrice(row, 'sl', o.stopPrice);
      if (row.tp?.orderId === o.id) this.adoptExternalPrice(row, 'tp', o.limitPrice);
    }
    const filledSize = o.size - o.unfilledSize;
    const done = FILLED_STATES.has(o.state) && filledSize > 0 && o.unfilledSize === 0;
    if (done && row.state !== 'closed') {
      if (o.id === row.sl?.orderId || o.clientOrderId === row.sl?.clientOrderId) return void this.finishRow(row, 'sl', o.averageFillPrice ?? row.sl?.price);
      if (o.id === row.tp?.orderId || o.clientOrderId === row.tp?.clientOrderId) return void this.finishRow(row, 'tp', o.averageFillPrice ?? row.tp?.price);
      if (row.closeClientOrderId && o.clientOrderId === row.closeClientOrderId) return void this.finishRow(row, row.pendingClose ?? 'manual', o.averageFillPrice);
    }
    if (o.state === 'cancelled' && !row.expectCancel && row.state === 'protected') {
      const isSl = o.id === row.sl?.orderId;
      const isTp = o.id === row.tp?.orderId;
      if (isTp && o.cancellationReason === 'no_position_left_for_reduce_only') {
        // Delta trims reduce-only orders when another row's exit shrinks the position. Put the take-profit back.
        row.tpOk = false;
        this.log.add('tp_trimmed', 'take-profit trimmed by exchange, will re-place', row.id);
        this.scheduleHealTp();
        return;
      }
      if (isSl || isTp) {
        if (isSl) { row.slOk = false; row.state = 'protection_failed'; }
        if (isTp) row.tpOk = false;
        this.alert('critical', `Row #${row.seq}: ${isSl ? 'stop-loss' : 'take-profit'} order was cancelled (${o.cancellationReason ?? 'unknown reason'}).`, row.id);
        this.log.add('error', `external cancel ${isSl ? 'SL' : 'TP'} ${o.cancellationReason ?? ''}`, row.id);
        void this.persistRows();
        this.changed();
      }
    }
  }

  // --------------------------------------------------------------- user actions

  /** Hot path. Synchronous checks and row reservation, then network work in the background. */
  enter(side: Side, clickAt: number = this.now()): { ok: true; rowId: string } | { ok: false; reason: string } {
    const gate = this.gate(side);
    if (!gate.ok) {
      this.alert('warn', gate.reason, undefined, 'gate');
      this.log.add('blocked', gate.reason);
      return gate;
    }
    this.clearAlert('gate');
    const { size, preset, product, estRisk } = gate;
    const t = this.now();
    const row: Row = {
      id: crypto.randomUUID(),
      seq: ++this.rowSeq,
      clientOrderId: newClientId('e', t),
      productId: product.id,
      symbol: product.symbol,
      side,
      size,
      state: 'sending',
      slOk: false,
      tpOk: false,
      slPoints: preset.sl,
      tpPoints: preset.tp,
      trailDistance: preset.trail,
      trailActive: false,
      estRiskUsd: estRisk,
      createdAt: t,
      timings: { click: clickAt },
    };
    this.rows.push(row);
    void this.runEntry(row);
    this.changed();
    return { ok: true, rowId: row.id };
  }

  async closeRow(rowId: string, reason: CloseReason = 'manual'): Promise<void> {
    const row = this.rows.find((r) => r.id === rowId);
    if (!row || CLOSED.has(row.state) || row.state === 'closing') return;
    if (row.state === 'sending' || row.state === 'protecting' || row.state === 'unknown') {
      row.pendingClose = reason; // handled as soon as the fill is known
      this.log.add('close_queued', reason, row.id);
      this.changed();
      return;
    }
    await this.sendRowClose(row, reason);
  }

  async closeLast(): Promise<void> {
    const r = [...this.activeRows()].reverse().find((x) => x.state !== 'closing');
    if (r) await this.closeRow(r.id);
  }

  async closeFirst(): Promise<void> {
    const r = this.activeRows().find((x) => x.state !== 'closing');
    if (r) await this.closeRow(r.id);
  }

  async closeAll(reason: CloseReason = 'close_all'): Promise<{ ok: boolean; avg?: number }> {
    if (!this.product) return { ok: false };
    const product = this.product;
    const rows = this.activeRows();
    for (const r of rows) {
      if (r.state === 'sending' || r.state === 'protecting' || r.state === 'unknown') r.pendingClose = reason;
    }
    const closable = rows.filter((r) => r.state !== 'sending' && r.state !== 'protecting' && r.state !== 'unknown');
    for (const r of closable) { r.state = 'closing'; r.pendingClose = reason; r.expectCancel = true; }
    this.log.add('close_all', `${closable.length} rows`);
    this.changed();
    // Size to close. Reduce-only orders can never flip a position, so asking for the larger of the tracked rows
    // and the streamed net size is safe, and it does not depend on the stream cache being current.
    const rowNet = rows.reduce((sum, r) => sum + (r.side === 'buy' ? r.size : -r.size), 0);
    const cacheNet = this.conn.priv && this.netSize !== null ? this.netSize : 0;
    let net = rowNet !== 0
      ? Math.sign(rowNet) * Math.max(Math.abs(rowNet), Math.sign(cacheNet) === Math.sign(rowNet) ? Math.abs(cacheNet) : 0)
      : cacheNet;
    const cancelP = this.ex.cancelAll(product.id).catch(async () => {
      await Promise.allSettled(closable.flatMap((r) => [r.sl?.orderId, r.tp?.orderId]).filter((x): x is number => !!x).map((id) => this.ex.cancelOrder(id, product.id)));
    });
    if (net === 0) net = (await this.ex.getPosition(product.id).catch(() => ({ size: NaN, entryPrice: 0 }))).size;
    if (!Number.isFinite(net)) {
      this.alert('critical', 'Close all: could not read the position. Check Delta now.');
      return { ok: false };
    }
    if (net === 0) {
      await cancelP;
      for (const r of closable) this.finishRow(r, reason, undefined);
      return { ok: true };
    }
    const cid = newClientId('x', this.now());
    for (const r of closable) r.closeClientOrderId = cid;
    try {
      const [order] = await Promise.all([
        this.ex.placeMarket({ productId: product.id, side: net > 0 ? 'sell' : 'buy', size: Math.abs(net), clientOrderId: cid, reduceOnly: true }),
        cancelP,
      ]);
      const avg = order.averageFillPrice ?? (await this.lookupAvg(cid));
      for (const r of closable) this.finishRow(r, reason, avg);
      this.netSize = 0;
      this.untracked = null;
      this.scheduleReconcile(800);
      return { ok: true, avg };
    } catch (e) {
      const flat = await this.ex.getPosition(product.id).then((p) => p.size === 0).catch(() => false);
      if (flat) {
        await cancelP;
        for (const r of closable) this.finishRow(r, 'external', undefined);
        this.log.add('close_all', 'position already flat');
        return { ok: true };
      }
      for (const r of closable) { r.state = r.slOk ? 'protected' : 'protection_failed'; r.expectCancel = false; }
      this.alert('critical', `Close all failed: ${errText(e)}. Check Delta now.`);
      this.log.add('error', `close_all failed ${errText(e)}`);
      this.changed();
      return { ok: false };
    }
  }

  async reverse(): Promise<void> {
    const dir = this.activeRows()[0]?.side;
    if (!dir) { this.alert('info', 'Nothing to reverse.'); return; }
    const res = await this.closeAll('reverse');
    if (!res.ok) return;
    for (let i = 0; i < 15; i++) {
      const net = this.product ? (await this.ex.getPosition(this.product.id).catch(() => null))?.size : null;
      if (net === 0) break;
      await this.sleep(200);
      if (i === 14) { this.alert('critical', 'Reverse stopped: position did not reach zero.'); return; }
    }
    this.enter(dir === 'buy' ? 'sell' : 'buy');
  }

  /** Manual trail. latestOnly applies it to the most recent row only. */
  manualTrail(latestOnly: boolean): void {
    if (!this.product || !this.tick || !this.preset) return;
    const protectedRows = this.rows.filter((r) => r.state === 'protected' && r.sl && r.avgPrice !== undefined);
    const targets = latestOnly ? protectedRows.slice(-1) : protectedRows;
    for (const r of targets) {
      const target = manualTrailTarget({
        side: r.side, avg: r.avgPrice!, ltp: this.tick.ltp, mtrail: this.preset.mtrail, currentSl: r.sl!.price, tick: this.product.tickSize,
      });
      if (target !== null) {
        this.log.add('manual_trail', `SL ${r.sl!.price} -> ${target}`, r.id);
        this.requestLevel(r, 'sl', target);
      }
    }
  }

  /** Stepper edit. direction +1 raises the price by one step, -1 lowers it. */
  editLevel(rowId: string, kind: 'sl' | 'tp', direction: 1 | -1): void {
    const r = this.rows.find((x) => x.id === rowId);
    if (!r || !this.product || !this.tick) return;
    const lv = r[kind];
    if (!lv?.orderId) return;
    const step = Number(this.product.tickSize) * Math.max(1, this.settings.stepTicks);
    const next = roundToTick(lv.price + direction * step, this.product.tickSize);
    const ok = kind === 'sl' ? slIsValid(r.side, next, this.tick.ltp) : tpIsValid(r.side, next, this.tick.ltp);
    if (!ok) { this.alert('warn', `Row #${r.seq}: ${kind.toUpperCase()} must stay on the ${kind === 'sl' ? 'loss' : 'profit'} side of the price.`, r.id, `edit${r.id}`); return; }
    this.log.add('edit', `${kind} ${lv.price} -> ${next}`, r.id);
    this.requestLevel(r, kind, next);
  }

  async retryProtection(rowId: string): Promise<void> {
    const r = this.rows.find((x) => x.id === rowId);
    if (!r || r.avgPrice === undefined || r.state === 'closing') return;
    r.state = 'protecting';
    this.changed();
    await this.placeProtection(r, true);
  }

  dismissAlert(id: string): void {
    this.alerts = this.alerts.filter((a) => a.id !== id);
    this.changed();
  }

  // ----------------------------------------------------------------- entry flow

  private gate(side: Side):
    | { ok: true; size: number; preset: Preset; product: ProductMeta; estRisk: number }
    | { ok: false; reason: string } {
    const no = (reason: string) => ({ ok: false as const, reason });
    if (!this.ready) return no('Locked. Unlock the extension in Settings first.');
    if (!this.armed) return no('Not armed. Press Space or click ARM.');
    if (!this.product || !this.preset) return no('Pair is not ready yet.');
    if (!this.tick || this.feedStale()) return no(`Price feed is stale (${this.conn.pub ? 'no data for ' + Math.round((this.now() - this.feedAt) / 1000) + 's' : 'disconnected'}). Entry blocked.`);
    const open = this.activeRows();
    if (open.some((r) => r.symbol !== this.product!.symbol)) return no(`Rows are open on ${open[0].symbol}.`);
    if (open.some((r) => r.side !== side)) return no('Opposite direction is open. Close first or use Reverse (R).');
    const size = computeContracts(this.preset, this.product.contractValue);
    if (!size.ok) return no(size.reason);
    this.rollDay();
    const reason = entryBlockedReason({
      limits: this.settings.limits,
      openRows: open.length,
      openRiskUsd: this.openRiskUsd(),
      newRiskUsd: size.estimatedRiskUsd,
      realizedTodayUsd: this.risk.realizedUsd,
      openMtmUsd: this.mtm().usd,
    });
    if (reason) return no(reason);
    return { ok: true, size: size.contracts, preset: this.preset, product: this.product, estRisk: size.estimatedRiskUsd };
  }

  private async runEntry(row: Row): Promise<void> {
    const persist = this.persistRows(); // started in the same tick as the order request
    row.timings.sent = this.now();
    this.log.add('entry', `${row.side} ${row.size} ${row.symbol} cid=${row.clientOrderId}`, row.id);
    let order: OrderInfo | null = null;
    try {
      order = await this.ex.placeMarket({ productId: row.productId, side: row.side, size: row.size, clientOrderId: row.clientOrderId });
    } catch (e) {
      if (e instanceof ExchangeError && e.kind === 'rejected') return this.rejectRow(row, errText(e), e);
      order = await this.resolveAmbiguous(row.clientOrderId);
      if (!order) {
        row.state = 'unknown';
        row.detail = 'Order outcome unknown. Check Delta before trading again.';
        this.alert('critical', `Row #${row.seq}: entry outcome unknown (${errText(e)}). Check Delta. The order was not resent.`, row.id);
        this.log.add('error', `entry unknown ${errText(e)}`, row.id);
        await persist.catch(() => undefined);
        this.changed();
        return;
      }
    }
    row.timings.acked = row.timings.acked ?? this.now();
    await persist.catch((e) => this.log.add('error', `persist failed ${errText(e)}`, row.id));
    if (row.state !== 'sending' && row.state !== 'unknown') return; // the stream fill already started protection
    await this.afterEntryAck(row, order);
  }

  private async afterEntryAck(row: Row, first: OrderInfo): Promise<void> {
    let o = first;
    if (!(o.unfilledSize === 0 && o.size > 0) && !FILLED_STATES.has(o.state) && o.state !== 'cancelled') {
      o = (await this.waitForFill(row.clientOrderId, o)) ?? o;
    }
    const filled = o.size - o.unfilledSize;
    if (filled <= 0) {
      if (o.state === 'cancelled') return this.rejectRow(row, `Entry cancelled (${o.cancellationReason ?? 'no fill'})`);
      row.state = 'unknown';
      this.alert('critical', `Row #${row.seq}: no fill confirmation. Check Delta.`, row.id);
      this.changed();
      return;
    }
    let avg = o.averageFillPrice;
    if (avg === undefined || !(avg > 0)) avg = await this.lookupAvg(row.clientOrderId);
    if (avg === undefined) {
      avg = this.tick?.ltp;
      this.alert('warn', `Row #${row.seq}: fill price unavailable, using last price for SL/TP.`, row.id);
    }
    await this.startProtection(row, filled, avg);
  }

  /** Fill confirmed (from the stream or the HTTP response). Runs once per row. */
  private async startProtection(row: Row, filled: number, avg: number | undefined): Promise<void> {
    if (row.state !== 'sending' && row.state !== 'unknown') return;
    row.size = filled;
    row.avgPrice = avg;
    row.timings.filled = this.now();
    row.state = 'protecting';
    this.log.add('fill', `size ${filled} avg ${avg}`, row.id);
    this.changed();
    await this.placeProtection(row, false);
  }

  private async placeProtection(row: Row, isRetry: boolean): Promise<void> {
    const product = this.product;
    if (!product || row.avgPrice === undefined) return;
    const { slPrice, tpPrice } = protectionLevels(row.side, row.avgPrice, row.slPoints, row.tpPoints, product.tickSize);
    const out = exitSide(row.side);
    const watchdog = setTimeout(() => {
      if (row.state === 'protecting') this.alert('critical', `Row #${row.seq}: protection not confirmed after ${PROTECTION_TIMEOUT_MS / 1000}s.`, row.id);
    }, PROTECTION_TIMEOUT_MS);
    const suffix = isRetry ? 'r' : '';
    const slCid = row.sl?.clientOrderId && !isRetry ? row.sl.clientOrderId : newClientId('s' + suffix, this.now());
    const tpCid = row.tp?.clientOrderId && !isRetry ? row.tp.clientOrderId : newClientId('t' + suffix, this.now());
    const needSl = !row.slOk;
    const needTp = !row.tpOk && tpPrice !== undefined;
    row.sl = row.sl ?? { clientOrderId: slCid, price: slPrice };
    if (needSl) row.sl = { clientOrderId: slCid, price: slPrice };
    if (needTp) row.tp = { clientOrderId: tpCid, price: tpPrice! };
    void this.persistRows();
    const slP = needSl
      ? this.safePlace(() => this.ex.placeStop({ productId: row.productId, side: out, size: row.size, stopPrice: priceString(slPrice, product.tickSize), clientOrderId: slCid }), slCid)
      : Promise.resolve<PlaceResult>({});
    const tpP = needTp
      ? this.safePlace(() => this.ex.placeLimit({ productId: row.productId, side: out, size: row.size, limitPrice: priceString(tpPrice!, product.tickSize), clientOrderId: tpCid }), tpCid)
      : Promise.resolve<PlaceResult>({});
    const [slRes, tpRes] = await Promise.all([slP, tpP]);
    clearTimeout(watchdog);
    if (needSl) {
      if (slRes.order) { row.sl!.orderId = slRes.order.id; row.sl!.confirmed = slPrice; row.slOk = true; }
      else this.log.add('error', `SL failed ${slRes.error}`, row.id);
    }
    if (needTp) {
      if (tpRes.order) { row.tp!.orderId = tpRes.order.id; row.tp!.confirmed = tpPrice; row.tpOk = true; }
      else {
        this.log.add('error', `TP failed ${tpRes.error}`, row.id);
        this.alert('warn', `Row #${row.seq}: take-profit not placed (${tpRes.error}).`, row.id);
      }
    }
    row.timings.protected = this.now();
    if (this.stateIs(row, 'closing')) return;
    if (row.slOk) {
      row.state = 'protected';
      this.clearAlertsForRow(row.id, 'critical');
      this.lastTrade = { ...row.timings, label: `#${row.seq} ${row.side}` };
      this.log.add('protected', `SL ${row.sl!.price} TP ${row.tp?.price ?? '-'}`, row.id);
    } else {
      row.state = 'protection_failed';
      this.alert('critical', `Row #${row.seq}: STOP-LOSS NOT PLACED (${slRes.error}). Retry or close now.`, row.id);
    }
    await this.persistRows();
    this.changed();
    if (row.pendingClose && !this.stateIs(row, 'closing')) await this.sendRowClose(row, row.pendingClose);
  }

  private async safePlace(fn: () => Promise<OrderInfo>, clientOrderId: string): Promise<PlaceResult> {
    try {
      return { order: await fn() };
    } catch (e) {
      if (e instanceof ExchangeError && e.kind === 'unknown') {
        const found = await this.resolveAmbiguous(clientOrderId);
        if (found) return { order: found };
      }
      return { error: errText(e) };
    }
  }

  private async resolveAmbiguous(clientOrderId: string): Promise<OrderInfo | null> {
    for (let i = 0; i < 4; i++) {
      await this.sleep(250 * (i + 1));
      try {
        const o = await this.ex.getOrderByClientId(clientOrderId);
        if (o) return o;
      } catch { /* keep trying */ }
    }
    return null;
  }

  private waitForFill(clientOrderId: string, current: OrderInfo): Promise<OrderInfo | null> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (o: OrderInfo | null) => {
        if (settled) return;
        settled = true;
        this.waiters.delete(clientOrderId);
        resolve(o);
      };
      this.waiters.set(clientOrderId, (o) => { if (o.unfilledSize === 0 || o.state === 'cancelled') done(o); });
      const poll = async () => {
        const end = this.now() + FILL_WAIT_MS;
        while (!settled && this.now() < end) {
          await this.sleep(400);
          if (settled) return;
          const o = await this.ex.getOrderByClientId(clientOrderId).catch(() => null);
          if (o && (o.unfilledSize === 0 || o.state === 'cancelled')) return done(o);
        }
        done(current);
      };
      void poll();
    });
  }

  private async lookupAvg(clientOrderId: string): Promise<number | undefined> {
    const o = await this.ex.getOrderByClientId(clientOrderId).catch(() => null);
    return o?.averageFillPrice && o.averageFillPrice > 0 ? o.averageFillPrice : undefined;
  }

  private stateIs(row: Row, s: Row['state']): boolean {
    return row.state === s;
  }

  private rejectRow(row: Row, reason: string, err?: unknown): void {
    row.state = 'rejected';
    this.rows = this.rows.filter((r) => r.id !== row.id);
    const clientIp = err && typeof (err as { clientIp?: string }).clientIp === 'string'
      ? (err as { clientIp: string }).clientIp : undefined;
    this.alert('warn', `Entry rejected: ${reason}`, undefined, 'reject', clientIp ? { clientIp } : {});
    this.log.add('rejected', reason, row.id);
    void this.persistRows();
    this.changed();
  }

  // ------------------------------------------------------------------- exits

  private async sendRowClose(row: Row, reason: CloseReason): Promise<void> {
    const product = this.product;
    if (!product) return;
    const prev = row.state;
    row.state = 'closing';
    row.pendingClose = reason;
    row.expectCancel = true;
    const cid = newClientId('x', this.now());
    row.closeClientOrderId = cid;
    this.log.add('close', `${reason} size ${row.size}`, row.id);
    this.changed();
    const cancels = [row.sl, row.tp].filter((l) => l?.orderId).map((l) => this.track(this.ex.cancelOrder(l!.orderId!, row.productId).catch(() => undefined)));
    try {
      const [order] = await Promise.all([
        this.ex.placeMarket({ productId: row.productId, side: exitSide(row.side), size: row.size, clientOrderId: cid, reduceOnly: true }),
        ...cancels,
      ]);
      if (this.stateIs(row, 'closed')) return; // SL/TP fired first and was already booked
      const avg = order.averageFillPrice ?? (await this.lookupAvg(cid));
      this.finishRow(row, reason, avg);
      this.scheduleReconcile(800);
    } catch (e) {
      row.expectCancel = false;
      if (this.stateIs(row, 'closed')) return;
      row.state = row.slOk && !cancels.length ? prev : 'protection_failed';
      row.slOk = false;
      row.tpOk = false;
      this.alert('critical', `Row #${row.seq}: close failed (${errText(e)}). Position may be unprotected.`, row.id);
      this.log.add('error', `close failed ${errText(e)}`, row.id);
      this.changed();
    }
  }

  private finishRow(row: Row, reason: CloseReason, exitPrice: number | undefined): void {
    if (row.state === 'closed') return;
    const product = this.product;
    row.state = 'closed';
    row.closeReason = reason;
    row.closedAt = this.now();
    row.exitPrice = exitPrice;
    if (exitPrice !== undefined && row.avgPrice !== undefined && product) {
      row.realizedPoints = pointsFor(row.side, row.avgPrice, exitPrice);
      row.realizedUsd = toUsd(row.realizedPoints, row.size, product.contractValue);
      this.rollDay();
      this.risk.realizedUsd += row.realizedUsd;
      this.risk.realizedPoints += row.realizedPoints;
      void this.kv.set(STORAGE.RISK_DAY, this.risk);
    }
    this.log.add('exit', `${reason} exit ${exitPrice ?? '?'} pts ${row.realizedPoints?.toFixed(2) ?? '?'} usd ${row.realizedUsd?.toFixed(4) ?? '?'}`, row.id);
    this.clearAlertsForRow(row.id);
    // Cancel the sibling protective order if it is still open.
    row.expectCancel = true;
    for (const l of [row.sl, row.tp]) {
      if (l?.orderId && reason !== 'close_all' && reason !== 'reverse' && reason !== 'manual') {
        this.track(this.ex.cancelOrder(l.orderId, row.productId).catch(() => undefined));
      }
    }
    this.scheduleHealTp();
    this.rows = this.rows.filter((r) => r.id !== row.id);
    void this.persistRows();
    this.changed();
  }

  // ------------------------------------------------------------------- trailing

  private runTrail(): void {
    const product = this.product;
    const tick = this.tick;
    if (!product || !tick) return;
    for (const r of this.rows) {
      if (r.state !== 'protected' || !r.sl || r.avgPrice === undefined || !(r.trailDistance > 0)) continue;
      const profit = pointsFor(r.side, r.avgPrice, tick.ltp);
      if (profit >= r.trailDistance) r.trailActive = true;
      const target = autoTrailTarget({ side: r.side, avg: r.avgPrice, ltp: tick.ltp, trail: r.trailDistance, currentSl: r.sl.price, tick: product.tickSize });
      if (target !== null) this.requestLevel(r, 'sl', target);
    }
  }

  private requestLevel(row: Row, kind: 'sl' | 'tp', price: number): void {
    const lv = row[kind];
    if (!lv?.orderId) return;
    lv.price = price;
    void this.pump(row, kind);
    this.changed();
  }

  /** At most one edit in flight per level. The latest requested price always wins. */
  private async pump(row: Row, kind: 'sl' | 'tp'): Promise<void> {
    const key = `${row.id}:${kind}`;
    const product = this.product;
    if (this.pumping.has(key) || !product) return;
    if ((this.retryAfter.get(key) ?? 0) > this.now()) return;
    this.pumping.add(key);
    try {
      for (let guard = 0; guard < 50; guard++) {
        const lv = row[kind];
        if (!lv?.orderId || row.state === 'closing' || row.state === 'closed') break;
        if (lv.confirmed === lv.price) break;
        const sending = lv.price;
        this.editedAt.set(key, this.now());
        try {
          await this.ex.editOrder({
            orderId: lv.orderId, productId: row.productId,
            ...(kind === 'sl' ? { stopPrice: priceString(sending, product.tickSize) } : { limitPrice: priceString(sending, product.tickSize) }),
          });
          lv.confirmed = sending;
          this.editedAt.set(key, this.now());
        } catch (e) {
          lv.price = lv.confirmed ?? lv.price;
          this.retryAfter.set(key, this.now() + 2000);
          this.log.add('error', `edit ${kind} failed ${errText(e)}`, row.id);
          if (!(e instanceof ExchangeError && e.kind === 'unknown')) this.alert('warn', `Row #${row.seq}: ${kind.toUpperCase()} update failed (${errText(e)}).`, row.id, `pump${key}`);
          break;
        }
      }
    } finally {
      this.pumping.delete(key);
      this.changed();
    }
  }

  /**
   * The user can drag the SL/TP lines on Delta's own chart, which edits the order on the exchange.
   * Take that price into the row so the panel matches the chart. Ignored while one of our own edits is
   * in flight or just finished, because stream events can arrive out of order.
   */
  private adoptExternalPrice(row: Row, kind: 'sl' | 'tp', price: number | undefined): void {
    const lv = row[kind];
    if (!lv || price === undefined || !(price > 0)) return;
    const key = `${row.id}:${kind}`;
    if (this.pumping.has(key) || this.now() - (this.editedAt.get(key) ?? 0) < 2000) return;
    if (lv.confirmed !== undefined && Math.abs(lv.confirmed - price) < 1e-9 && Math.abs(lv.price - price) < 1e-9) return;
    this.log.add('external_edit', `${kind} ${lv.price} -> ${price} (changed outside the panel)`, row.id);
    lv.price = price;
    lv.confirmed = price;
    this.changed();
  }

  // ------------------------------------------------------------ take-profit heal

  private track<T>(p: Promise<T>): Promise<T> {
    this.inflightCancels.add(p);
    void p.finally(() => this.inflightCancels.delete(p));
    return p;
  }

  private scheduleHealTp(): void {
    if (this.healTimer) return;
    this.healTimer = setTimeout(() => { this.healTimer = null; void this.healTakeProfits(); }, 150);
  }

  /**
   * Delta cancels a reduce-only limit order when another row's exit leaves too little position
   * (cancellation_reason no_position_left_for_reduce_only). Wait for our own cancels to land, then re-place it.
   */
  private async healTakeProfits(): Promise<void> {
    await Promise.allSettled([...this.inflightCancels]);
    const product = this.product;
    const tick = this.tick;
    if (!product || !tick) return;
    for (const r of this.rows) {
      if (r.state !== 'protected' || r.tpOk || !(r.tpPoints > 0) || !r.tp || r.avgPrice === undefined) continue;
      if (!tpIsValid(r.side, r.tp.price, tick.ltp)) {
        this.alert('warn', `Row #${r.seq}: take-profit was removed and price is already past it.`, r.id);
        r.tp = undefined;
        continue;
      }
      const cid = newClientId('t', this.now());
      const res = await this.safePlace(() => this.ex.placeLimit({ productId: r.productId, side: exitSide(r.side), size: r.size, limitPrice: priceString(r.tp!.price, product.tickSize), clientOrderId: cid }), cid);
      if (res.order) {
        r.tp = { clientOrderId: cid, price: r.tp.price, orderId: res.order.id, confirmed: r.tp.price };
        r.tpOk = true;
        this.log.add('tp_restored', `TP ${r.tp.price}`, r.id);
      } else {
        this.alert('warn', `Row #${r.seq}: could not restore take-profit (${res.error}).`, r.id);
      }
    }
    await this.persistRows();
    this.changed();
  }

  // -------------------------------------------------------------- reconciliation

  scheduleReconcile(ms: number): void {
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer);
    this.reconcileTimer = setTimeout(() => { this.reconcileTimer = null; void this.reconcile(); }, ms);
  }

  /** Compare local rows with the exchange. Reports differences, never edits orders silently. */
  async reconcile(): Promise<void> {
    const product = this.product;
    if (!product || !this.ready) return;
    try {
      const [pos, orders] = await Promise.all([this.ex.getPosition(product.id), this.ex.getOpenOrders(product.id)]);
      this.netSize = pos.size;
      // Rows stuck in transient states: resolve by client order id.
      for (const r of this.rows.filter((x) => x.state === 'sending' || x.state === 'unknown')) {
        const o = await this.ex.getOrderByClientId(r.clientOrderId).catch(() => null);
        if (o && o.size - o.unfilledSize > 0) await this.afterEntryAck(r, o);
        else if (o && o.state === 'cancelled') this.rejectRow(r, 'cancelled');
      }
      const openIds = new Set(orders.map((o) => o.id));
      for (const r of this.rows) {
        for (const o of orders) {
          if (r.sl?.orderId === o.id) this.adoptExternalPrice(r, 'sl', o.stopPrice);
          if (r.tp?.orderId === o.id) this.adoptExternalPrice(r, 'tp', o.limitPrice);
        }
      }
      const known = new Set<number>();
      for (const r of this.rows) for (const l of [r.sl, r.tp]) if (l?.orderId) known.add(l.orderId);
      // Protected rows whose stop is gone while the position is flat were closed outside the tool.
      if (pos.size === 0) {
        for (const r of this.rows.filter((x) => x.state === 'protected' || x.state === 'protection_failed')) {
          let exit: number | undefined;
          let reason: CloseReason = 'external';
          for (const [lv, why] of [[r.sl, 'sl'], [r.tp, 'tp']] as const) {
            if (lv?.orderId) {
              const o = await this.ex.getOrder(lv.orderId).catch(() => null);
              if (o && o.state === 'closed' && o.unfilledSize === 0 && o.averageFillPrice) { exit = o.averageFillPrice; reason = why; }
            }
          }
          this.finishRow(r, reason, exit);
        }
      } else {
        const expected = this.rows.filter((x) => !CLOSED.has(x.state)).reduce((s, r) => s + (r.side === 'buy' ? r.size : -r.size), 0);
        if (this.rows.length > 0 && Math.abs(expected - pos.size) > 1e-9) {
          this.alert('warn', `Exchange position (${pos.size}) differs from tracked rows (${expected}). Check Delta.`, undefined, 'mismatch');
        } else this.clearAlert('mismatch');
        // Protected rows whose take-profit is gone (for example trimmed by the exchange).
        let healNeeded = false;
        for (const r of this.rows.filter((x) => x.state === 'protected' && x.tpOk && x.tp?.orderId && !openIds.has(x.tp.orderId))) {
          r.tpOk = false;
          healNeeded = true;
        }
        if (healNeeded) this.scheduleHealTp();
        // Protected rows whose SL is not open any more.
        for (const r of this.rows.filter((x) => x.state === 'protected' && x.sl?.orderId && !openIds.has(x.sl.orderId))) {
          r.slOk = false;
          r.state = 'protection_failed';
          this.alert('critical', `Row #${r.seq}: stop-loss order is not open on the exchange.`, r.id);
        }
      }
      this.untracked = this.rows.length === 0 && pos.size !== 0 ? { size: pos.size } : null;
      this.orphans = orders.filter((o) => o.reduceOnly && !known.has(o.id)).length;
      await this.persistRows();
    } catch (e) {
      this.log.add('error', `reconcile failed ${errText(e)}`);
    }
    this.changed();
  }

  async cancelOrphans(): Promise<void> {
    const product = this.product;
    if (!product) return;
    const orders = await this.ex.getOpenOrders(product.id);
    const known = new Set<number>();
    for (const r of this.rows) for (const l of [r.sl, r.tp]) if (l?.orderId) known.add(l.orderId);
    await Promise.allSettled(orders.filter((o) => o.reduceOnly && !known.has(o.id)).map((o) => this.ex.cancelOrder(o.id, product.id)));
    await this.reconcile();
  }

  /** Create a tracked row for a position opened outside the tool, with default SL/TP from the preset. */
  async adoptPosition(): Promise<void> {
    const product = this.product;
    const preset = this.preset;
    if (!product || !preset) return;
    const pos = await this.ex.getPosition(product.id);
    if (pos.size === 0) return;
    const side: Side = pos.size > 0 ? 'buy' : 'sell';
    const t = this.now();
    const row: Row = {
      id: crypto.randomUUID(), seq: ++this.rowSeq, clientOrderId: newClientId('a', t), productId: product.id, symbol: product.symbol,
      side, size: Math.abs(pos.size), avgPrice: pos.entryPrice, state: 'protecting', slOk: false, tpOk: false,
      slPoints: preset.sl, tpPoints: preset.tp, trailDistance: preset.trail, trailActive: false, estRiskUsd: 0, createdAt: t,
      timings: { click: t, filled: t },
    };
    this.rows.push(row);
    this.untracked = null;
    this.log.add('adopt', `size ${pos.size} avg ${pos.entryPrice}`, row.id);
    await this.placeProtection(row, false);
  }

  // ---------------------------------------------------------------------- state

  getState(base: Pick<UiState, 'locked' | 'hasCredentials'>): UiState {
    const m = this.mtm();
    return {
      env: this.settings.env,
      locked: base.locked,
      hasCredentials: base.hasCredentials,
      armed: this.armed,
      publicConnected: this.conn.pub,
      privateConnected: this.conn.priv,
      symbol: this.symbol,
      product: this.product,
      ltp: this.tick?.ltp ?? null,
      bid: this.tick?.bid ?? null,
      ask: this.tick?.ask ?? null,
      tickAgeMs: this.tick ? this.now() - this.feedAt : null,
      preset: this.preset,
      settings: this.settings,
      rows: this.rows,
      netSize: this.netSize,
      bookedUsd: this.risk.realizedUsd,
      bookedPoints: this.risk.realizedPoints,
      mtmUsd: m.usd,
      mtmPoints: m.points,
      openRiskUsd: this.openRiskUsd(),
      blockedReason: this.blockedReason(),
      alerts: this.visibleAlerts(),
      lastTrade: this.lastTrade,
      untracked: this.untracked,
      orphanOrders: this.orphans,
    };
  }

  activeRows(): Row[] {
    return this.rows.filter((r) => !CLOSED.has(r.state));
  }

  private blockedReason(): string | null {
    const l = this.settings.limits;
    if (l.dailyMaxLoss > 0 && this.risk.realizedUsd + this.mtm().usd <= -l.dailyMaxLoss) return `Daily max loss reached (${l.dailyMaxLoss} USD)`;
    return null;
  }

  private mtm(): { points: number; usd: number } {
    const cv = this.product?.contractValue ?? 0;
    const ltp = this.tick?.ltp ?? null;
    let points = 0;
    let usd = 0;
    for (const r of this.rows) {
      if (r.avgPrice === undefined || CLOSED.has(r.state)) continue;
      const p = rowOpenPoints(r, ltp);
      points += p;
      usd += toUsd(p, r.size, cv);
    }
    return { points, usd };
  }

  private openRiskUsd(): number {
    const cv = this.product?.contractValue ?? 0;
    return this.rows.reduce((s, r) => s + (r.avgPrice === undefined ? r.estRiskUsd : riskToStopUsd(r, cv)), 0);
  }

  private matchesRow(r: Row, o: OrderInfo): boolean {
    return (
      (o.id !== undefined && (o.id === r.sl?.orderId || o.id === r.tp?.orderId)) ||
      (!!o.clientOrderId && (o.clientOrderId === r.sl?.clientOrderId || o.clientOrderId === r.tp?.clientOrderId || o.clientOrderId === r.closeClientOrderId || o.clientOrderId === r.clientOrderId))
    );
  }

  private rollDay(): void {
    const k = dayKey(this.now());
    if (this.risk.dayKey !== k) {
      this.risk = { dayKey: k, realizedUsd: 0, realizedPoints: 0 };
      void this.kv.set(STORAGE.RISK_DAY, this.risk);
    }
  }

  private async persistRows(): Promise<void> {
    await this.kv.set(STORAGE.ROWS, this.rows);
  }

  // --------------------------------------------------------------------- alerts

  private alert(level: AlertLevel, text: string, rowId?: string, key?: string, extra?: Partial<Alert>): void {
    const id = key ?? `${this.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.alerts = this.alerts.filter((a) => a.id !== id);
    this.alerts.push({ id, level, text, at: this.now(), rowId, ...extra });
    if (this.alerts.length > 20) this.alerts.shift();
    this.log.add('alert', `${level}: ${text}`, rowId);
    this.changed();
  }

  private clearAlert(id: string): void {
    if (this.alerts.some((a) => a.id === id)) { this.alerts = this.alerts.filter((a) => a.id !== id); this.changed(); }
  }

  private clearAlertsForRow(rowId: string, level?: AlertLevel): void {
    this.alerts = this.alerts.filter((a) => !(a.rowId === rowId && (!level || a.level === level)));
  }

  private visibleAlerts(): Alert[] {
    const t = this.now();
    this.alerts = this.alerts.filter((a) => a.level === 'critical' || t - a.at < 8000);
    return this.alerts;
  }
}

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
