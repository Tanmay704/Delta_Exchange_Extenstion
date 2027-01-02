import type { ActionName, Preset, Row, UiState } from '@shared/types';
import type { Msg } from '@shared/messages';
import { decimalsOf } from '../core/decimal';
import { formatMoney, fromUsd, toUsdAmount } from '../core/money';
import { pointsFor, toUsd } from '../core/pnl';
import { OVERLAY_CSS } from './overlay.css';
import { actionForKey, isTypingTarget } from './keys';
import { detectSymbol } from './symbol';

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

class Overlay {
  private host: HTMLElement;
  private root: ShadowRoot;
  private wrap!: HTMLElement;
  private port: chrome.runtime.Port | null = null;
  private state: UiState | null = null;
  private nextId = 1;
  private pending = new Map<number, (v: unknown) => void>();
  private lastRowsHtml = '';
  private lastAlertsHtml = '';
  private raf = 0;
  private symbol: string | null = null;
  private cfgOpen = false;
  private collapsed = false;
  private retry = 0;
  private dead = false;
  private flash: { side: 'buy' | 'sell'; until: number } | null = null;
  private toast: { text: string; until: number } | null = null;

  constructor() {
    this.host = document.createElement('div');
    this.host.id = 'ocs-overlay-host';
    this.root = this.host.attachShadow({ mode: 'closed' });
    this.build();
    document.documentElement.appendChild(this.host);
    window.addEventListener('keydown', (e) => this.onKey(e), true);
    void this.restorePosition();
    this.connect();
    setInterval(() => this.watchPage(), 1000);
    this.watchPage();
  }

  // ------------------------------------------------------------------- shell
  private build(): void {
    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;
    this.wrap = document.createElement('div');
    this.wrap.className = 'wrap';
    this.wrap.innerHTML = `
      <div class="bar" id="bar">
        <span class="title">Delta Scalper</span><span id="env" class="badge demo">DEMO</span>
        <span id="feed" class="dot" title="price feed"></span>
        <span class="sp"></span>
        <button class="ibtn" data-act="collapse" title="Collapse">▁</button>
      </div>
      <div class="top">
        <div class="pair"><span class="sym" id="sym">-</span><span class="ltp" id="ltp">-</span><span class="ba" id="ba"></span></div>
        <div class="actions">
          <button class="btn buy" id="buy" data-act="buy">BUY <small>↑</small></button>
          <button class="btn sell" id="sell" data-act="sell">SELL <small>↓</small></button>
          <button class="arm" id="arm" data-act="arm" title="Arm / disarm entries (Space)">ARM</button>
          <button class="tool" data-act="config" title="Config (A)">⚙</button>
          <button class="tool" data-act="trail" title="Manual trail (T). Shift+T: latest row">⇡</button>
          <button class="tool" data-act="reverse" title="Reverse (R)">⇄</button>
          <button class="tool danger" data-act="closeall" title="Close all (C)">✕</button>
        </div>
      </div>
      <div class="stats">
        <div><div class="lbl" data-act="unit">Booked P/L</div><div class="val" id="booked">0</div></div>
        <div><div class="lbl" data-act="unit">MTM</div><div class="val" id="mtm">0</div></div>
        <div><div class="lbl">Open rows</div><div class="val" id="nrows">0</div></div>
        <div><div class="lbl">Net</div><div class="val" id="net">-</div></div>
      </div>
      <div class="tbl" id="rows"></div>
      <div class="alerts" id="alerts"></div>
      <div class="foot" id="foot"></div>
      <div id="cfg"></div>`;
    this.root.append(style, this.wrap);
    this.wrap.style.top = '80px';
    this.wrap.style.right = '20px';
    this.wrap.addEventListener('pointerdown', (e) => this.onPointer(e));
    this.dragSetup();
  }

  private $(id: string): HTMLElement { return this.wrap.querySelector('#' + id) as HTMLElement; }

  private async restorePosition(): Promise<void> {
    try {
      const v = (await chrome.storage.local.get('ocs.ui'))['ocs.ui'] as { left?: number; top?: number; collapsed?: boolean } | undefined;
      if (v?.left !== undefined && v.top !== undefined) {
        this.wrap.style.left = `${Math.max(0, Math.min(v.left, window.innerWidth - 120))}px`;
        this.wrap.style.top = `${Math.max(0, Math.min(v.top, window.innerHeight - 40))}px`;
        this.wrap.style.right = 'auto';
      }
      if (v?.collapsed) { this.collapsed = true; this.wrap.classList.add('collapsed'); }
    } catch { /* storage unavailable */ }
  }

  private savePosition(): void {
    const r = this.wrap.getBoundingClientRect();
    void chrome.storage.local.set({ 'ocs.ui': { left: r.left, top: r.top, collapsed: this.collapsed } }).catch(() => undefined);
  }

  private dragSetup(): void {
    const bar = this.$('bar');
    bar.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('[data-act]')) return;
      const r = this.wrap.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      const move = (m: PointerEvent) => {
        this.wrap.style.left = `${Math.max(0, Math.min(m.clientX - dx, window.innerWidth - 120))}px`;
        this.wrap.style.top = `${Math.max(0, Math.min(m.clientY - dy, window.innerHeight - 40))}px`;
        this.wrap.style.right = 'auto';
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); this.savePosition(); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }

  // ---------------------------------------------------------------- messaging
  private connect(): void {
    if (this.dead) return;
    if (!chrome.runtime?.id) return this.showDead();
    try {
      this.port = chrome.runtime.connect({ name: 'overlay' });
    } catch { return this.showDead(); }
    this.retry = 0;
    this.port.onMessage.addListener((m: { type: string; state?: UiState; id?: number; res?: unknown }) => {
      if (m.type === 'STATE' && m.state) { this.state = m.state; this.scheduleRender(); }
      else if (m.type === 'RESULT' && m.id !== undefined) { this.pending.get(m.id)?.(m.res); this.pending.delete(m.id); }
    });
    this.port.onDisconnect.addListener(() => {
      this.port = null;
      void chrome.runtime?.id;
      if (!chrome.runtime?.id) return this.showDead();
      setTimeout(() => this.connect(), Math.min(250 * 2 ** this.retry++, 5000));
    });
    if (this.symbol) void this.send({ type: 'SET_SYMBOL', symbol: this.symbol });
  }

  private showDead(): void {
    this.dead = true;
    this.wrap.innerHTML = '<div class="stale">Delta Scalper was updated or reloaded. Refresh this page to continue.</div>';
  }

  private send(msg: Msg): Promise<{ ok?: boolean; reason?: string; error?: string } & Record<string, unknown>> {
    return new Promise((resolve) => {
      if (!this.port) { resolve({ ok: false, error: 'Not connected to the extension.' }); return; }
      const id = this.nextId++;
      this.pending.set(id, resolve as (v: unknown) => void);
      try { this.port.postMessage({ id, msg }); } catch { this.pending.delete(id); resolve({ ok: false, error: 'Not connected to the extension.' }); }
    });
  }

  private async act(msg: Msg): Promise<void> {
    const res = await this.send(msg);
    if (res && res.ok === false) this.showToast(String(res.reason ?? res.error ?? 'Rejected'));
  }

  private showToast(text: string): void {
    this.toast = { text, until: Date.now() + 4000 };
    this.scheduleRender();
    setTimeout(() => this.scheduleRender(), 4100);
  }

  // ------------------------------------------------------------------- input
  private watchPage(): void {
    const sym = detectSymbol(location.pathname);
    this.host.style.display = sym || this.state?.symbol ? '' : 'none';
    if (sym && sym !== this.symbol) {
      this.symbol = sym;
      void this.send({ type: 'SET_SYMBOL', symbol: sym });
    }
  }

  private onKey(e: KeyboardEvent): void {
    if (this.dead || !this.state) return;
    const target = e.composedPath()[0];
    if (isTypingTarget(target)) return;
    const action = actionForKey(e, this.state.settings.keys);
    if (!action) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.runAction(action);
  }

  private runAction(action: ActionName): void {
    switch (action) {
      case 'buy': return this.entry('buy');
      case 'sell': return this.entry('sell');
      case 'closeLast': void this.act({ type: 'CLOSE_LAST' }); return;
      case 'closeFirst': void this.act({ type: 'CLOSE_FIRST' }); return;
      case 'closeAll': void this.act({ type: 'CLOSE_ALL' }); return;
      case 'reverse': void this.act({ type: 'REVERSE' }); return;
      case 'manualTrail': void this.act({ type: 'MANUAL_TRAIL', latestOnly: false }); return;
      case 'manualTrailLatest': void this.act({ type: 'MANUAL_TRAIL', latestOnly: true }); return;
      case 'config': this.toggleConfig(); return;
      case 'arm': void this.act({ type: 'SET_ARMED', armed: !this.state?.armed }); return;
    }
  }

  private entry(side: 'buy' | 'sell'): void {
    this.flash = { side, until: Date.now() + 250 };
    this.paintButtons();
    setTimeout(() => this.paintButtons(), 280);
    void this.act({ type: 'ENTER', side, at: Date.now() });
  }

  private onPointer(e: PointerEvent): void {
    if (e.button !== 0) return;
    const el = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!el) return;
    const act = el.dataset.act!;
    const rowId = el.dataset.row;
    switch (act) {
      case 'buy': case 'sell': this.entry(act); break;
      case 'arm': this.runAction('arm'); break;
      case 'config': this.toggleConfig(); break;
      case 'trail': void this.act({ type: 'MANUAL_TRAIL', latestOnly: e.shiftKey }); break;
      case 'reverse': void this.act({ type: 'REVERSE' }); break;
      case 'closeall': void this.act({ type: 'CLOSE_ALL' }); break;
      case 'collapse': this.collapsed = !this.collapsed; this.wrap.classList.toggle('collapsed', this.collapsed); this.savePosition(); break;
      case 'unit': void this.act({ type: 'SET_PNL_UNIT', unit: this.state?.settings.pnlUnit === 'points' ? 'money' : 'points' }); break;
      case 'close-row': if (rowId) void this.act({ type: 'CLOSE_ROW', rowId }); break;
      case 'retry': if (rowId) void this.act({ type: 'RETRY_PROTECTION', rowId }); break;
      case 'sl-up': case 'sl-dn': case 'tp-up': case 'tp-dn':
        if (rowId) void this.act({ type: 'EDIT_LEVEL', rowId, kind: act.startsWith('sl') ? 'sl' : 'tp', direction: act.endsWith('up') ? 1 : -1 });
        break;
      case 'dismiss': if (el.dataset.id) void this.act({ type: 'DISMISS_ALERT', id: el.dataset.id }); break;
      case 'reconcile': void this.act({ type: 'RECONCILE' }); break;
      case 'orphans': void this.act({ type: 'CANCEL_ORPHANS' }); break;
      case 'adopt': void this.act({ type: 'ADOPT' }); break;
    }
  }

  // ------------------------------------------------------------------ render
  private scheduleRender(): void {
    if (this.raf || this.dead) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); });
  }

  private paintButtons(): void {
    const f = this.flash && this.flash.until > Date.now() ? this.flash.side : null;
    this.$('buy')?.classList.toggle('sent', f === 'buy');
    this.$('sell')?.classList.toggle('sent', f === 'sell');
  }

  private render(): void {
    const s = this.state;
    if (!s || this.dead) return;
    const dec = s.product ? decimalsOf(s.product.tickSize) : 2;
    const px = (v: number | null | undefined) => (v === null || v === undefined ? '-' : v.toFixed(dec));
    const cur = s.settings;
    this.wrap.classList.toggle('live', s.env === 'live');
    const env = this.$('env');
    env.textContent = s.env === 'live' ? 'LIVE' : 'DEMO';
    env.className = `badge ${s.env}`;
    const ok = s.publicConnected && (s.tickAgeMs ?? 99999) < Math.max(s.settings.maxTickAgeMs, 6000);
    this.$('feed').className = `dot ${ok ? 'ok' : ''}`;
    this.$('sym').textContent = s.symbol ?? '-';
    this.$('ltp').textContent = px(s.ltp);
    this.$('ba').textContent = s.bid !== null && s.ask !== null ? `${px(s.bid)} / ${px(s.ask)}` : '';
    const arm = this.$('arm');
    arm.textContent = s.armed ? 'ARMED' : 'ARM';
    arm.classList.toggle('on', s.armed);
    this.paintButtons();

    const pnl = (points: number, usd: number) => (cur.pnlUnit === 'points' ? `${points.toFixed(2)}` : formatMoney(usd, cur));
    const cls = (v: number) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
    const booked = this.$('booked');
    booked.textContent = pnl(s.bookedPoints, s.bookedUsd);
    booked.className = `val ${cls(s.bookedUsd)}`;
    const mtm = this.$('mtm');
    mtm.textContent = pnl(s.mtmPoints, s.mtmUsd);
    mtm.className = `val ${cls(s.mtmUsd)}`;
    this.$('nrows').textContent = String(s.rows.length);
    this.$('net').textContent = s.netSize === null ? '-' : String(s.netSize);

    // Rows table
    const html = s.rows.length === 0
      ? `<div class="empty">${s.locked ? 'Locked. Open Settings and unlock with your passphrase.' : s.hasCredentials ? 'No open rows' : 'Add API credentials in Settings'}</div>`
      : `<table><thead><tr><th>#</th><th>SIDE</th><th>SIZE</th><th>AVG</th><th>LTP</th><th>SL</th><th>TG</th><th>P/L</th><th></th></tr></thead><tbody>${s.rows.map((r) => this.rowHtml(r, s, px)).join('')}</tbody></table>`;
    if (html !== this.lastRowsHtml) { this.$('rows').innerHTML = html; this.lastRowsHtml = html; }
    const total = s.rows.reduce((a, r) => a + r.size, 0);
    this.$('rows').title = `Net on exchange: ${s.netSize ?? '?'} | tracked: ${total}`;

    // Alerts and toast
    const alerts = [...s.alerts];
    if (this.toast && this.toast.until > Date.now()) alerts.push({ id: 'toast', level: 'warn', text: this.toast.text, at: Date.now() });
    if (s.blockedReason) alerts.push({ id: 'blocked', level: 'critical', text: s.blockedReason, at: 0 });
    if (s.untracked) alerts.push({ id: 'untracked', level: 'warn', text: `Untracked position on exchange (size ${s.untracked.size}).`, at: 0 });
    let ah = alerts.map((a) => {
      const extra = a.id === 'untracked' ? '<button data-act="adopt">Adopt</button>' : '';
      let ipBlock = '';
      if (a.clientIp) {
        const deltaUrl = 'https://india.delta.exchange/app/account/api-management';
        ipBlock = ` <span style="font-size:11px;background:#1f2d42;padding:2px 7px;border-radius:4px;letter-spacing:.3px;">Your IP: <b style="user-select:all">${esc(a.clientIp)}</b></span> <a href="${deltaUrl}" target="_blank" style="color:#9ec3ff;font-weight:600;text-decoration:none;" title="Open Delta API Keys page">Add it on Delta →</a>`;
      }
      const x = a.id === 'toast' || a.id === 'blocked' || a.id === 'untracked' ? '' : `<button data-act="dismiss" data-id="${esc(a.id)}">×</button>`;
      return `<div class="alert ${a.level}"><span class="t">${esc(a.text)}${ipBlock}</span>${extra}${x}</div>`;
    }).join('');
    if (s.orphanOrders > 0) ah += `<div class="alert warn"><span class="t">${s.orphanOrders} reduce-only order(s) not linked to any row.</span><button data-act="orphans">Cancel them</button></div>`;
    if (ah !== this.lastAlertsHtml) { this.$('alerts').innerHTML = ah; this.lastAlertsHtml = ah; }

    // Footer
    const lt = s.lastTrade;
    const ms = (a?: number, b?: number) => (a !== undefined && b !== undefined ? `${Math.max(0, Math.round(b - a))} ms` : '-');
    this.$('foot').innerHTML = [
      `Feed: <b>${s.publicConnected ? 'live' : 'down'}</b>`,
      `Orders: <b>${s.privateConnected ? 'live' : 'REST only'}</b>`,
      `Risk open: <b>${formatMoney(s.openRiskUsd, cur)}</b>`,
      lt ? `Last ${esc(lt.label)}: click→sent <b>${ms(lt.click, lt.sent)}</b> · →ack <b>${ms(lt.click, lt.acked)}</b> · →protected <b>${ms(lt.click, lt.protected)}</b>` : '',
      `<span data-act="reconcile" style="cursor:pointer;text-decoration:underline">Reconcile</span>`,
    ].filter(Boolean).join(' · ');
  }

  private rowHtml(r: Row, s: UiState, px: (v: number | null | undefined) => string): string {
    const cv = s.product?.contractValue ?? 0;
    const pts = r.avgPrice !== undefined && s.ltp !== null ? pointsFor(r.side, r.avgPrice, s.ltp) : 0;
    const usd = toUsd(pts, r.size, cv);
    const pl = s.settings.pnlUnit === 'points' ? pts.toFixed(2) : formatMoney(usd, s.settings);
    const plc = pts > 0 ? 'pos' : pts < 0 ? 'neg' : '';
    const stepper = (kind: 'sl' | 'tp') => `<span class="step"><span data-act="${kind}-up" data-row="${esc(r.id)}">▲</span><span data-act="${kind}-dn" data-row="${esc(r.id)}">▼</span></span>`;
    const lv = (kind: 'sl' | 'tp') => (r[kind] ? `${px(r[kind]!.price)}${r.state === 'protected' ? stepper(kind) : ''}` : '<span class="mut">-</span>');
    let state = '';
    if (r.state === 'protected') state = r.trailActive ? '<span class="st">TRAIL</span>' : '';
    else if (r.state === 'protection_failed') state = `<span class="st bad">NO SL</span> <span class="st" data-act="retry" data-row="${esc(r.id)}" style="cursor:pointer">retry</span>`;
    else state = `<span class="st">${esc(r.state)}</span>`;
    return `<tr><td>${r.seq}</td><td class="${r.side === 'buy' ? 'side-b' : 'side-s'}">${r.side === 'buy' ? 'BUY' : 'SELL'}</td><td>${r.size}</td><td>${px(r.avgPrice)}</td><td>${px(s.ltp)}</td><td>${lv('sl')}</td><td>${lv('tp')}</td><td class="${plc}">${pl} ${state}</td><td><span class="x" data-act="close-row" data-row="${esc(r.id)}" title="Close this row">⊗</span></td></tr>`;
  }

  // ------------------------------------------------------------ config panel
  private toggleConfig(): void {
    this.cfgOpen = !this.cfgOpen;
    const host = this.$('cfg');
    if (!this.cfgOpen || !this.state?.preset) { host.innerHTML = ''; this.cfgOpen = false; return; }
    const s = this.state;
    const p = s.preset!;
    const tick = s.product ? Number(s.product.tickSize) : 1;
    const money = (v: number) => Number(fromUsd(v, s.settings).toFixed(4));
    const field = (id: string, label: string, value: number, step: number) =>
      `<div class="fld"><label>${label}</label><div class="in"><span class="pm" data-pm="-" data-for="${id}" data-step="${step}">−</span><input type="number" id="f-${id}" value="${value}" step="${step}" min="0"><span class="pm" data-pm="+" data-for="${id}" data-step="${step}">+</span></div></div>`;
    host.innerHTML = `<div class="cfg"><div class="cfgbox">
      <h3>CONFIG PANEL · ${esc(p.symbol)}</h3>
      <div class="grid">
        ${field('risk', `RISK (${s.settings.currency})`, money(p.riskAmount), 1)}
        ${field('fixedQty', 'FIXED QTY', p.fixedQty, 1)}
        ${field('maxQty', 'MAX QTY / ENTRY', p.maxQtyPerEntry, 1)}
        ${field('sl', 'SL (points)', p.sl, tick)}
        ${field('tp', 'TP (points, 0 off)', p.tp, tick)}
        ${field('trail', 'TRAIL (starts after profit = trail)', p.trail, tick)}
        ${field('mtrail', 'MTRAIL (manual, key T)', p.mtrail, tick)}
        ${field('lev', 'LEVERAGE (0 = unchanged)', p.leverage, 1)}
      </div>
      <div class="row2">
        <label>Quantity mode <select id="f-mode"><option value="risk" ${p.qtyMode === 'risk' ? 'selected' : ''}>Risk based</option><option value="fixed" ${p.qtyMode === 'fixed' ? 'selected' : ''}>Fixed qty</option></select></label>
        <label>Pair <input type="text" id="f-sym" value="${esc(p.symbol)}" size="12"></label>
        <button class="cancel" data-cfg="cancel">Cancel</button><button class="save" data-cfg="save">Save</button>
      </div>
      <div class="note">Contracts = floor(risk ÷ (SL × contract value)). Risk is an estimate: slippage or a gap can lose more. Presets are saved per pair.</div>
      <div class="err" id="f-err"></div></div></div>`;
    host.onpointerdown = (e) => {
      const t = e.target as HTMLElement;
      const pm = t.closest('[data-pm]') as HTMLElement | null;
      if (pm) {
        const input = host.querySelector(`#f-${pm.dataset.for}`) as HTMLInputElement;
        const step = Number(pm.dataset.step) || 1;
        const next = Math.max(0, Number(input.value || 0) + (pm.dataset.pm === '+' ? step : -step));
        input.value = String(Number(next.toFixed(8)));
        e.stopPropagation();
        return;
      }
      const c = t.closest('[data-cfg]') as HTMLElement | null;
      if (c?.dataset.cfg === 'cancel') { this.cfgOpen = false; host.innerHTML = ''; }
      if (c?.dataset.cfg === 'save') void this.saveConfig(host, p);
      if (c) e.stopPropagation();
    };
  }

  private async saveConfig(host: HTMLElement, base: Preset): Promise<void> {
    const s = this.state!;
    const v = (id: string) => Number((host.querySelector(`#f-${id}`) as HTMLInputElement).value);
    const mode = (host.querySelector('#f-mode') as HTMLSelectElement).value as 'risk' | 'fixed';
    const newSymbol = (host.querySelector('#f-sym') as HTMLInputElement).value.trim();
    const preset: Preset = {
      ...base, symbol: base.symbol, qtyMode: mode,
      riskAmount: toUsdAmount(v('risk'), s.settings), fixedQty: v('fixedQty'), maxQtyPerEntry: v('maxQty'),
      sl: v('sl'), tp: v('tp'), trail: v('trail'), mtrail: v('mtrail'), leverage: v('lev'),
    };
    const err = host.querySelector('#f-err') as HTMLElement;
    if (!(preset.sl > 0)) { err.textContent = 'SL must be greater than 0.'; return; }
    const res = await this.send({ type: 'SAVE_PRESET', preset });
    if (res.ok === false) { err.textContent = String(res.error ?? 'Could not save.'); return; }
    if (newSymbol && newSymbol !== base.symbol) await this.send({ type: 'SET_SYMBOL', symbol: newSymbol });
    this.cfgOpen = false;
    host.innerHTML = '';
  }
}

if (!(window as unknown as { __ocsOverlay?: boolean }).__ocsOverlay && window.top === window) {
  (window as unknown as { __ocsOverlay?: boolean }).__ocsOverlay = true;
  new Overlay();
}
