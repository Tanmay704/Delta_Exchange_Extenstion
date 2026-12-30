import type { UiState } from '@shared/types';

const s = document.getElementById('s')!;
document.getElementById('o')!.addEventListener('click', () => { void chrome.runtime.openOptionsPage(); });
chrome.runtime.sendMessage({ type: 'GET_STATE' }).then((r: { ok: boolean; state?: UiState }) => {
  const st = r?.state;
  if (!st) { s.textContent = 'Not available.'; return; }
  s.textContent = `${st.env.toUpperCase()} · ${st.locked ? 'locked' : 'unlocked'} · ${st.rows.length} open row(s)`;
}).catch(() => { s.textContent = 'Extension is starting. Try again.'; });
