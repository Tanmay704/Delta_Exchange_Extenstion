import type { ActionName, GlobalSettings, UiState } from '@shared/types';
import { DEFAULT_KEYS } from '@shared/constants';
import { normalizeKey } from '../overlay/keys';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const send = (m: unknown) => chrome.runtime.sendMessage(m) as Promise<{ ok?: boolean; error?: string; state?: UiState; csv?: string } & Record<string, unknown>>;
const say = (id: string, text: string, ok = false) => { const el = $(id); el.textContent = text; el.className = `msg ${ok ? 'ok' : text ? 'err' : ''}`; };

const KEY_LABELS: Record<ActionName, string> = {
  buy: 'Buy', sell: 'Sell', closeLast: 'Close last row', closeFirst: 'Close first row', closeAll: 'Close all',
  reverse: 'Reverse', manualTrail: 'Manual trail (all rows)', manualTrailLatest: 'Manual trail (latest row)', config: 'Config panel', arm: 'Arm / disarm',
};
let keys: Record<ActionName, string> = { ...DEFAULT_KEYS };

function showKey(k: string): string { return k === ' ' ? 'Space' : k; }

function renderKeys(): void {
  const host = $('keys');
  host.innerHTML = '';
  for (const a of Object.keys(KEY_LABELS) as ActionName[]) {
    const label = document.createElement('label');
    label.textContent = KEY_LABELS[a];
    const input = document.createElement('input');
    input.readOnly = true;
    input.value = showKey(keys[a]);
    input.addEventListener('keydown', (e) => {
      e.preventDefault();
      const n = normalizeKey(e);
      if (!n) return;
      const clash = (Object.keys(keys) as ActionName[]).find((o) => o !== a && keys[o] === n);
      if (clash) { say('saveMsg', `"${showKey(n)}" is already used for ${KEY_LABELS[clash]}.`); return; }
      keys[a] = n;
      input.value = showKey(n);
      say('saveMsg', '');
    });
    label.appendChild(input);
    host.appendChild(label);
  }
}

function fill(s: UiState): void {
  const g = s.settings;
  $('envBadge').textContent = s.env === 'live' ? 'LIVE' : 'DEMO';
  $('envBadge').className = `badge ${s.env}`;
  ($('env') as HTMLSelectElement).value = s.env;
  $('status').textContent = `${s.locked ? 'Locked' : 'Unlocked'} · credentials ${s.hasCredentials ? 'saved' : 'not saved'} for ${s.env} · price feed ${s.publicConnected ? 'connected' : 'disconnected'}`;
  ($('dailyMaxLoss') as HTMLInputElement).value = String(g.limits.dailyMaxLoss);
  ($('maxTotalRisk') as HTMLInputElement).value = String(g.limits.maxTotalRisk);
  ($('maxOpenRows') as HTMLInputElement).value = String(g.limits.maxOpenRows);
  ($('currency') as HTMLSelectElement).value = g.currency;
  ($('usdInr') as HTMLInputElement).value = String(g.usdInr);
  ($('pnlUnit') as HTMLSelectElement).value = g.pnlUnit;
  ($('stepTicks') as HTMLInputElement).value = String(g.stepTicks);
  ($('maxTickAgeMs') as HTMLInputElement).value = String(g.maxTickAgeMs);
  keys = { ...DEFAULT_KEYS, ...g.keys };
  renderKeys();
}

async function refresh(): Promise<void> {
  const r = await send({ type: 'GET_STATE' });
  if (r.state) fill(r.state);
}

$('unlock').addEventListener('click', async () => {
  const r = await send({ type: 'UNLOCK', passphrase: ($('unlockPass') as HTMLInputElement).value });
  say('unlockMsg', r.ok ? 'Unlocked.' : String(r.error ?? 'Failed.'), !!r.ok);
  if (r.ok) ($('unlockPass') as HTMLInputElement).value = '';
  await refresh();
});
$('lock').addEventListener('click', async () => {
  const r = await send({ type: 'LOCK' });
  say('unlockMsg', r.ok ? 'Locked.' : String(r.error ?? 'Failed.'), !!r.ok);
  await refresh();
});
$('saveCreds').addEventListener('click', async () => {
  const r = await send({
    type: 'SAVE_CREDENTIALS', env: ($('credEnv') as HTMLSelectElement).value,
    apiKey: ($('apiKey') as HTMLInputElement).value, apiSecret: ($('apiSecret') as HTMLInputElement).value, passphrase: ($('credPass') as HTMLInputElement).value,
  });
  say('credMsg', r.ok ? 'Saved and encrypted.' : String(r.error ?? 'Invalid input. Check all fields.'), !!r.ok);
  if (r.ok) for (const id of ['apiKey', 'apiSecret', 'credPass']) ($(id) as HTMLInputElement).value = '';
  await refresh();
});
$('test').addEventListener('click', async () => {
  const r = await send({ type: 'TEST_CONNECTION' });
  if (r.ok) { say('credMsg', 'Connection works.', true); return; }
  const msg = String(r.error ?? 'Failed.');
  const ipMatch = msg.match(/Your current IP is ([\d.:a-fA-F]+)/);
  if (ipMatch) {
    const url = 'https://india.delta.exchange/app/account/api-management';
    const el = $('credMsg');
    el.className = 'msg err';
    el.innerHTML = `${msg.replace(ipMatch[0], '')} &nbsp;<span style="background:#1a2436;padding:2px 8px;border-radius:4px;font-family:monospace;user-select:all">${ipMatch[1]}</span> &nbsp;<a href="${url}" target="_blank" style="color:#9ec3ff;font-weight:600;">Add it on Delta →</a>`;
  } else {
    say('credMsg', msg);
  }
});
($('env') as HTMLSelectElement).addEventListener('change', () => {
  $('liveConfirm').style.display = ($('env') as HTMLSelectElement).value === 'live' ? '' : 'none';
});
$('switchEnv').addEventListener('click', async () => {
  const r = await send({ type: 'SWITCH_ENV', env: ($('env') as HTMLSelectElement).value, confirm: ($('liveConfirm') as HTMLInputElement).value });
  say('envMsg', r.ok ? 'Environment switched. Unlock if needed.' : String(r.error ?? 'Failed.'), !!r.ok);
  await refresh();
});
$('saveAll').addEventListener('click', async () => {
  const n = (id: string) => Number(($(id) as HTMLInputElement).value);
  const patch: Partial<GlobalSettings> = {
    limits: { dailyMaxLoss: n('dailyMaxLoss'), maxTotalRisk: n('maxTotalRisk'), maxOpenRows: n('maxOpenRows') },
    currency: ($('currency') as HTMLSelectElement).value as 'USD' | 'INR',
    usdInr: n('usdInr'),
    pnlUnit: ($('pnlUnit') as HTMLSelectElement).value as 'points' | 'money',
    stepTicks: n('stepTicks'),
    maxTickAgeMs: n('maxTickAgeMs'),
    keys,
  };
  const r = await send({ type: 'SAVE_SETTINGS', patch });
  say('saveMsg', r.ok ? 'Saved.' : String(r.error ?? 'Failed.'), !!r.ok);
  await refresh();
});
$('exportLog').addEventListener('click', async () => {
  const r = await send({ type: 'EXPORT_LOG' });
  if (!r.ok || typeof r.csv !== 'string') { say('saveMsg', 'Export failed.'); return; }
  const url = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `delta-scalper-log-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

void refresh();
setInterval(() => void refresh(), 5000);
