const statusEl = document.getElementById('status');
const detailsEl = document.getElementById('details');
const errorEl = document.getElementById('error');
const refreshButton = document.getElementById('refresh') as HTMLButtonElement | null;

async function refresh() {
  if (refreshButton) refreshButton.disabled = true;
  if (statusEl) statusEl.textContent = 'Checking Delta REST and WebSocket connections…';
  if (errorEl) { errorEl.textContent = ''; errorEl.hidden = true; }
  try {
    const rest = await chrome.runtime.sendMessage({ type: 'TEST_CONNECTION' });
    if (!rest?.ok) throw new Error(rest?.error ?? 'REST authentication failed');
    let state = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
    if (!state?.streams?.privateConnected || !state?.streams?.publicConnected) {
      await chrome.runtime.sendMessage({ type: 'CONNECT_STREAMS' });
      await new Promise(resolve => setTimeout(resolve, 700));
      state = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
    }
    const streams = state?.streams;
    if (statusEl) statusEl.textContent = 'Delta Demo REST API connected';
    if (detailsEl) detailsEl.textContent = `Private stream: ${streams?.privateAuthenticated ? 'Authenticated' : streams?.privateConnected ? 'Connected, authenticating' : 'Disconnected'} · Public stream: ${streams?.publicConnected ? 'Connected' : 'Disconnected'}`;
  } catch (error) {
    if (statusEl) statusEl.textContent = 'Delta Demo disconnected';
    const detail = error instanceof Error ? error.message : String(error);
    if (errorEl) { errorEl.textContent = /context invalidated|receiving end does not exist|message port closed/i.test(detail) ? 'Extension was reloaded or restarted. Close and reopen this popup.' : detail; errorEl.hidden = false; }
  } finally {
    if (refreshButton) refreshButton.disabled = false;
  }
}
refreshButton?.addEventListener('click', () => void refresh());
void refresh();
