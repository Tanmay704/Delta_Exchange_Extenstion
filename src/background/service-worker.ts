import { ENDPOINTS } from '@shared/constants';
import { isPrivileged, parseMsg, type Msg } from '@shared/messages';
import type { Env, UiState } from '@shared/types';
import { Engine, errText } from '../engine/engine';
import type { KV } from '../engine/exchange';
import { DeltaRest, type Credentials } from './rest';
import { Streams } from './ws';
import { Vault } from './vault';

// ------------------------------------------------------------------ storage
const local: KV = {
  async get<T>(key: string) { return (await chrome.storage.local.get(key))[key] as T | undefined; },
  async set(key, value) { await chrome.storage.local.set({ [key]: value === undefined ? null : value }); },
};
const session: KV = {
  async get<T>(key: string) { return (await chrome.storage.session.get(key))[key] as T | undefined ?? undefined; },
  async set(key, value) { await chrome.storage.session.set({ [key]: value === undefined ? null : value }); },
};

// -------------------------------------------------------------------- wiring
const vault = new Vault(local, session);
let creds: Credentials | null = null;
let env: Env = 'demo';
let ports = new Set<chrome.runtime.Port>();
let pushTimer: ReturnType<typeof setTimeout> | null = null;

const rest = new DeltaRest({ baseUrl: () => ENDPOINTS[env].rest, credentials: () => creds });

const streams = new Streams(ENDPOINTS.demo, () => creds, {
  onTick: (p) => engine.onTick({ ltp: p }),
  onAlive: () => engine.onAlive(),
  onBook: (b, a) => engine.onBook(b, a),
  onOrder: (o) => engine.onOrderEvent(o),
  onPosition: (s) => engine.onPosition(s),
  onFill: (f) => engine.onFill(f),
  onConnection: (pub, priv) => engine.setConnection(pub, priv),
  onLog: (k, d) => engine.log.add(k, d),
});

const engine = new Engine({
  exchange: rest,
  kv: local,
  onChange: schedulePush,
  onSymbol: (symbol) => streams.setSymbol(symbol, null),
  onProduct: (p) => streams.setProductId(p.id),
});

// ----------------------------------------------------------------- state push
async function currentState(): Promise<UiState> {
  return engine.getState({ locked: creds === null, hasCredentials: await vault.has(env) });
}

function schedulePush(): void {
  if (pushTimer || ports.size === 0) return;
  pushTimer = setTimeout(async () => {
    pushTimer = null;
    const state = await currentState();
    for (const p of ports) {
      try { p.postMessage({ type: 'STATE', state }); } catch { ports.delete(p); }
    }
  }, 50);
}

// ---------------------------------------------------------------------- boot
async function startTrading(): Promise<void> {
  if (!creds) return;
  streams.setEndpoints(ENDPOINTS[env]);
  if (!streams.isRunning()) streams.start();
  engine.setReady(true);
  await engine.loadProduct();
}

async function stopTrading(): Promise<void> {
  streams.stop();
  engine.setReady(false);
}

const booted: Promise<void> = (async () => {
  await engine.init();
  env = engine.settings.env;
  creds = await vault.session_get(env);
  if (creds) await startTrading();
  engine.setConnection(false, false);
})().catch((e) => engine.log.add('error', `boot failed ${errText(e)}`));

// ------------------------------------------------------------- sender checks
const ALLOWED_HOST = /(^|\.)(delta\.exchange|deltaex\.org)$/i;

function fromExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
}
function fromDeltaTab(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || !sender.tab || typeof sender.url !== 'string') return false;
  try {
    const u = new URL(sender.url);
    return u.protocol === 'https:' && ALLOWED_HOST.test(u.hostname);
  } catch { return false; }
}

// ------------------------------------------------------------------- handler
async function handle(msg: Msg): Promise<unknown> {
  await booted;
  switch (msg.type) {
    case 'GET_STATE': return { ok: true, state: await currentState() };
    case 'ENTER': return engine.enter(msg.side, msg.at);
    case 'CLOSE_ROW': await engine.closeRow(msg.rowId); return { ok: true };
    case 'CLOSE_FIRST': await engine.closeFirst(); return { ok: true };
    case 'CLOSE_LAST': await engine.closeLast(); return { ok: true };
    case 'CLOSE_ALL': return engine.closeAll();
    case 'REVERSE': await engine.reverse(); return { ok: true };
    case 'MANUAL_TRAIL': engine.manualTrail(msg.latestOnly); return { ok: true };
    case 'EDIT_LEVEL': engine.editLevel(msg.rowId, msg.kind, msg.direction); return { ok: true };
    case 'RETRY_PROTECTION': await engine.retryProtection(msg.rowId); return { ok: true };
    case 'SET_ARMED': engine.setArmed(msg.armed); return { ok: true };
    case 'SET_SYMBOL': return { ok: await engine.setSymbol(msg.symbol) };
    case 'SAVE_PRESET': await engine.savePreset(msg.preset); return { ok: true };
    case 'DISMISS_ALERT': engine.dismissAlert(msg.id); return { ok: true };
    case 'RECONCILE': await engine.reconcile(); return { ok: true };
    case 'CANCEL_ORPHANS': await engine.cancelOrphans(); return { ok: true };
    case 'ADOPT': await engine.adoptPosition(); return { ok: true };
    case 'SET_PNL_UNIT': await engine.saveSettings({ pnlUnit: msg.unit }); return { ok: true };
    case 'SAVE_SETTINGS': await engine.saveSettings(msg.patch); return { ok: true };
    case 'SAVE_CREDENTIALS':
      await vault.save(msg.env, { apiKey: msg.apiKey, apiSecret: msg.apiSecret }, msg.passphrase);
      if (msg.env === env) { creds = { apiKey: msg.apiKey, apiSecret: msg.apiSecret }; await startTrading(); }
      return { ok: true };
    case 'UNLOCK':
      creds = await vault.unlock(env, msg.passphrase);
      await startTrading();
      return { ok: true };
    case 'LOCK':
      if (engine.activeRows().length > 0) return { ok: false, error: 'Close open rows first. Locking stops the trail engine.' };
      await vault.lock();
      creds = null;
      await stopTrading();
      return { ok: true };
    case 'SWITCH_ENV': {
      if (msg.env === env) return { ok: true };
      if (engine.activeRows().length > 0) return { ok: false, error: 'Close open rows before switching environment.' };
      if (msg.env === 'live' && msg.confirm !== 'LIVE') return { ok: false, error: 'Type LIVE to confirm trading with real funds.' };
      await stopTrading();
      env = msg.env;
      await engine.saveSettings({ env });
      creds = await vault.session_get(env);
      if (creds) await startTrading();
      return { ok: true };
    }
    case 'TEST_CONNECTION':
      try { const r = await rest.testConnection(); return { ok: true, balances: r.balances }; } catch (e) { return { ok: false, error: errText(e) }; }
    case 'EXPORT_LOG': return { ok: true, csv: engine.log.toCsv() };
  }
}

async function guarded(raw: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const msg = parseMsg(raw);
  if (!msg) return { ok: false, error: 'Invalid message.' };
  const privileged = isPrivileged(msg);
  if (privileged ? !fromExtensionPage(sender) : !(fromExtensionPage(sender) || fromDeltaTab(sender))) {
    return { ok: false, error: 'Sender not allowed.' };
  }
  try {
    return await handle(msg);
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
  void guarded(raw, sender).then(sendResponse);
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'overlay' || !(fromDeltaTab(port.sender ?? {}) || fromExtensionPage(port.sender ?? {}))) { port.disconnect(); return; }
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  port.onMessage.addListener((raw) => {
    const id = (raw as { id?: number })?.id;
    void guarded((raw as { msg?: unknown })?.msg, port.sender ?? {}).then((res) => {
      try { port.postMessage({ type: 'RESULT', id, res }); } catch { /* port closed */ }
    });
  });
  void booted.then(async () => port.postMessage({ type: 'STATE', state: await currentState() }));
});

// Backup wake-up and reconciliation. WebSocket traffic is what normally keeps the worker alive.
chrome.alarms.create('ocs-heartbeat', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'ocs-heartbeat') return;
  await booted;
  if (creds && !streams.isRunning()) await startTrading();
  else if (creds) void engine.reconcile();
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
});

