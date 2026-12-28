import { DEFAULT_RISK_SETTINGS, STORAGE_KEYS } from '@shared/constants';
import { getStorageValue } from '@shared/storage';
import type { ApiCredentials, DeltaStreamEvent, RiskSettings } from '@shared/types';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const credentialsStatusEl = byId('credentials-status');
const riskStatusEl = byId('risk-status');
const events: DeltaStreamEvent[] = [];
const setCredentialsStatus = (message: string) => { if (credentialsStatusEl) credentialsStatusEl.textContent = message; };
const setRiskStatus = (message: string, success = false) => {
  const node = riskStatusEl;
  if (!node) return;
  const show = byId<HTMLInputElement>('show-save-message')?.checked ?? true;
  if (success && !show) { node.textContent = ''; return; }
  node.textContent = message;
};
const send = async (message: Record<string, unknown>) => {
  let response: any;
  try { response = await chrome.runtime.sendMessage(message); }
  catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/context invalidated|receiving end does not exist|message port closed/i.test(detail)) throw new Error('Extension was reloaded or restarted. Close and reopen this Settings tab.');
    throw error;
  }
  if (!response?.ok) throw new Error(response?.error ?? 'Request failed');
  return response;
};

async function load(): Promise<void> {
  // Run background settings migration before reading the saved form values.
  try { await send({ type: 'GET_STATUS' }); } catch { /* status refresh below reports connection/context errors */ }
  const uiPrefs = await chrome.storage.local.get('showRiskSaveConfirmation');
  byId<HTMLInputElement>('show-save-message')!.checked = uiPrefs.showRiskSaveConfirmation !== false;
  const creds = await getStorageValue<ApiCredentials>(STORAGE_KEYS.CREDENTIALS);
  const cfg = { ...DEFAULT_RISK_SETTINGS, ...(await getStorageValue<Partial<RiskSettings>>(STORAGE_KEYS.SETTINGS)) };
  if (creds && byId<HTMLInputElement>('api-key')) byId<HTMLInputElement>('api-key')!.value = creds.apiKey;
  byId<HTMLInputElement>('symbol')!.value = cfg.productSymbol;
  byId<HTMLInputElement>('sl-distance')!.value = String(cfg.stopLossDistance);
  byId<HTMLInputElement>('tp-distance')!.value = String(cfg.takeProfitDistance);
  byId<HTMLInputElement>('trail-distance')!.value = String(cfg.trailingDistance);
  byId<HTMLInputElement>('quantity')!.value = String(cfg.defaultQuantity);
  byId<HTMLInputElement>('leverage')!.value = String(cfg.leverage);
  byId<HTMLSelectElement>('trigger')!.value = cfg.triggerMethod;
  byId<HTMLInputElement>('auto-protect')!.checked = cfg.autoProtect;
  byId<HTMLInputElement>('manual-override')!.checked = cfg.manualOverride;
  await refresh();
}

async function refresh(): Promise<void> {
  try {
    const state = await send({ type: 'GET_STATUS' });
    const s = state.streams;
    byId('public-status')!.textContent = s.publicConnected ? 'Connected' : 'Disconnected';
    byId('private-status')!.textContent = s.privateConnected ? 'Connected' : 'Disconnected';
    byId('auth-status')!.textContent = s.privateAuthenticated ? 'Authenticated' : 'Not authenticated';
  } catch (error) { setCredentialsStatus(error instanceof Error ? error.message : String(error)); }
}

byId<HTMLFormElement>('credentials-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await send({ type: 'SAVE_CREDENTIALS', payload: {
      apiKey: byId<HTMLInputElement>('api-key')!.value.trim(),
      apiSecret: byId<HTMLInputElement>('api-secret')!.value.trim(),
    }});
    byId<HTMLInputElement>('api-secret')!.value = '';
    setCredentialsStatus('Demo credentials saved.');
  } catch (error) { setCredentialsStatus(error instanceof Error ? error.message : String(error)); }
});

byId<HTMLInputElement>('show-save-message')?.addEventListener('change', async (event) => {
  const checked = (event.currentTarget as HTMLInputElement).checked;
  await chrome.storage.local.set({ showRiskSaveConfirmation: checked });
  if (!checked && riskStatusEl?.textContent?.startsWith('Risk defaults saved.')) riskStatusEl.textContent = '';
});

byId('save-settings')?.addEventListener('click', async () => {
  try {
    const cfg: RiskSettings = {
      productSymbol: byId<HTMLInputElement>('symbol')!.value.trim().toUpperCase(),
      stopLossDistance: Number(byId<HTMLInputElement>('sl-distance')!.value),
      takeProfitDistance: Number(byId<HTMLInputElement>('tp-distance')!.value),
      trailingDistance: Number(byId<HTMLInputElement>('trail-distance')!.value),
      defaultQuantity: Number(byId<HTMLInputElement>('quantity')!.value),
      leverage: 0,
      triggerMethod: byId<HTMLSelectElement>('trigger')!.value as RiskSettings['triggerMethod'],
      autoProtect: byId<HTMLInputElement>('auto-protect')!.checked,
      manualOverride: byId<HTMLInputElement>('manual-override')!.checked,
    };
    await send({ type: 'SAVE_SETTINGS', payload: cfg });
    const lev = Number(byId<HTMLInputElement>('leverage')!.value);
    if (lev > 0) await send({ type: 'SET_LEVERAGE', payload: { leverage: lev } });
    setRiskStatus('Risk defaults saved. Floating BUY/SELL controls will use this quantity and leverage.', true);
  } catch (error) { setRiskStatus(error instanceof Error ? error.message : String(error)); }
});

byId('clear-entry-lock')?.addEventListener('click', async () => {
  if (!window.confirm('Have you manually checked Delta and confirmed there is no open position and no open order of any kind (including SL/TP/trailing)? The extension will verify position and all open orders before clearing its safety lock.')) return;
  try {
    const result = await send({ type: 'CLEAR_ENTRY_LOCK' });
    setRiskStatus(result.message ?? 'Entry safety lock cleared.');
  } catch (error) { setRiskStatus(error instanceof Error ? error.message : String(error)); }
});

byId('apply-existing')?.addEventListener('click', async () => {
  try {
    const result = await send({ type: 'SYNC_STATE' });
    byId('position-output')!.textContent = JSON.stringify(result.data, null, 2);
    setRiskStatus('Reconciliation completed. Review the position and protection before continuing.');
  } catch (error) { setRiskStatus(error instanceof Error ? error.message : String(error)); }
});

byId('test-connection')?.addEventListener('click', async () => {
  try { await send({ type: 'TEST_CONNECTION' }); setCredentialsStatus('Demo REST authentication successful.'); }
  catch (error) { setCredentialsStatus(error instanceof Error ? error.message : String(error)); }
});
byId('connect-streams')?.addEventListener('click', async () => {
  try { await send({ type: 'CONNECT_STREAMS' }); setCredentialsStatus('WebSocket connection requested.'); await refresh(); }
  catch (error) { setCredentialsStatus(error instanceof Error ? error.message : String(error)); }
});
byId('disconnect-streams')?.addEventListener('click', async () => {
  try { await send({ type: 'DISCONNECT_STREAMS' }); await refresh(); }
  catch (error) { setCredentialsStatus(error instanceof Error ? error.message : String(error)); }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'DELTA_STREAM_EVENT') {
    events.unshift(message.payload as DeltaStreamEvent);
    events.splice(40);
    byId('event-output')!.textContent = events.map((e) =>
      `[${new Date(e.receivedAt).toLocaleTimeString()}] ${e.socket} / ${e.type}\n${JSON.stringify(e.data)}`
    ).join('\n\n');
  }
  if (message?.type === 'DELTA_PROTECTION_STATUS') {
    byId('position-output')!.textContent = JSON.stringify(message.payload, null, 2);
    if (message.payload?.ok === false) setRiskStatus(`Protection error: ${message.payload.error ?? 'unknown error'}`);
  }
});
void load();
window.setInterval(() => void refresh(), 4000);
