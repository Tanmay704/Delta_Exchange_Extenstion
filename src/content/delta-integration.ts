/** Delta Scalper floating market-entry controls. */
(() => {
  if (document.getElementById('delta-scalper-dock')) return;

  const dock = document.createElement('aside');
  dock.id = 'delta-scalper-dock';
  dock.innerHTML = `
    <div class="ds-head" id="ds-drag-handle"><strong>Delta Scalper</strong><button id="ds-minimize" aria-label="Minimize" title="Minimize">−</button></div>
    <div class="ds-toolbar"><div id="ds-status" role="status" aria-live="polite">Checking Delta connection…</div><button id="ds-refresh" type="button" title="Refresh connection, position and protection status">↻ Refresh</button></div>
    <div id="ds-error" role="alert" aria-live="assertive" hidden></div>
    <div id="ds-connection-detail">REST: checking · Private stream: checking · Public stream: checking</div>
    <div id="ds-position">Position: checking…</div>
    <div id="ds-protection" class="ds-protection">Protection levels: waiting for exchange confirmation…</div>
    <div class="ds-entry-row">
      <button id="ds-buy" class="ds-buy">BUY</button>
      <button id="ds-sell" class="ds-sell">SELL</button>
    </div>
    <small>Use ONLY these extension buttons for managed entries. Delta's native BUY/SELL controls are independent and are not intercepted. Market orders use saved quantity and leverage.</small>
  `;
  const style = document.createElement('style');
  style.textContent = `
    #delta-scalper-dock{position:fixed;z-index:2147483646;top:120px;right:16px;width:270px;background:#111923;color:#eef4ff;border:1px solid #3a4a60;border-radius:10px;padding:12px;font:12px/1.4 Arial,sans-serif;box-shadow:0 8px 28px #0008;user-select:none}
    #delta-scalper-dock *{box-sizing:border-box}
    #delta-scalper-dock .ds-head{display:flex;justify-content:space-between;align-items:center;font-size:14px;margin-bottom:8px;cursor:move;touch-action:none}
    #delta-scalper-dock.ds-minimized{width:160px;padding:9px}
    #delta-scalper-dock.ds-minimized .ds-body{display:none}
    #delta-scalper-dock #ds-minimize{background:transparent;font-size:20px;padding:0 7px;line-height:1}
    #delta-scalper-dock button{border:0;border-radius:5px;padding:9px;color:white;cursor:pointer;font-weight:700}
    #delta-scalper-dock button:disabled{opacity:.45;cursor:wait}
    #delta-scalper-dock .ds-entry-row{display:flex;gap:8px;margin-top:10px}
    #delta-scalper-dock .ds-entry-row button{flex:1;font-size:14px;padding:12px}
    #delta-scalper-dock .ds-buy{background:#16834a}
    #delta-scalper-dock .ds-sell{background:#bd3543}
    #delta-scalper-dock small{color:#f0c879;display:block;margin-top:9px;line-height:1.45}
    #delta-scalper-dock .ds-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:6px 0;}
    #delta-scalper-dock #ds-status{color:#9fc4ff;min-height:17px;overflow-wrap:anywhere;flex:1}
    #delta-scalper-dock #ds-refresh{background:#30445b;color:#fff;padding:6px 9px;white-space:nowrap;font-size:11px}
    #delta-scalper-dock #ds-refresh:disabled{opacity:.55}
    #delta-scalper-dock #ds-error{display:block;margin:7px 0;padding:9px;border:1px solid #a94442;border-radius:5px;background:#3a2025;color:#ffd9dc;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;max-height:150px;overflow:auto;user-select:text;}
    #delta-scalper-dock #ds-error[hidden]{display:none}
    #delta-scalper-dock #ds-connection-detail{color:#aebed0;font-size:10px;line-height:1.45;margin:4px 0 7px;overflow-wrap:anywhere}
    #delta-scalper-dock #ds-position{padding:8px;background:#1c2938;border-radius:5px;overflow-wrap:anywhere}
    #delta-scalper-dock .ds-protection{margin-top:7px;padding:8px;background:#172331;border:1px solid #35485d;border-radius:5px;white-space:pre-line;overflow-wrap:anywhere;color:#d8e4f2}
  `;
  document.documentElement.append(style, dock);
  const body = document.createElement('div');
  body.className = 'ds-body';
  while (dock.children.length > 1) body.append(dock.children[1]);
  dock.append(body);

  const el = (id: string) => dock.querySelector<HTMLElement>(`#${id}`);
  const send = async (message: Record<string, unknown>) => {
    try {
      const result = await chrome.runtime.sendMessage(message);
      if (!result?.ok) throw new Error(result?.error ?? 'Extension action failed');
      return result;
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error);
      if (/context invalidated|receiving end does not exist|message port closed/i.test(messageText)) {
        throw new Error('Extension was reloaded or its background context restarted. Refresh this Delta tab (Ctrl+Shift+R) to reconnect.');
      }
      throw error;
    }
  };
  const status = (message: string) => { const node = el('ds-status'); if (node) node.textContent = message; };
  const showError = (message?: string) => {
    const node = el('ds-error');
    if (!node) return;
    node.hidden = !message;
    node.textContent = message ? `ERROR · ${message}` : '';
  };
  let refreshInProgress = false;
  const setBusy = (busy: boolean) => {
    (el('ds-buy') as HTMLButtonElement).disabled = busy;
    (el('ds-sell') as HTMLButtonElement).disabled = busy;
  };

  async function refresh(manual = false) {
    if (refreshInProgress) return;
    refreshInProgress = true;
    const refreshButton = el('ds-refresh') as HTMLButtonElement | null;
    if (refreshButton) refreshButton.disabled = true;
    if (manual) { status('Refreshing Delta connection and account state…'); showError(); }
    try {
      // REST authentication is authoritative for API connectivity. WebSocket
      // status is shown separately so an unauthenticated stream is not called connected.
      let restConnected = false;
      let restError = '';
      try {
        await send({ type: 'TEST_CONNECTION' });
        restConnected = true;
      } catch (error) {
        restError = error instanceof Error ? error.message : String(error);
      }
      // Re-request stream connection on manual refresh and when either socket is down.
      let state = await send({ type: 'GET_STATUS' });
      let safetyMessage = '';
      if (restConnected && state.entryIntent?.phase === 'protection_failed') {
        const reconciled = await send({ type: 'RECONCILE_SAFETY_STATE' });
        if (reconciled.cleared) state = await send({ type: 'GET_STATUS' });
        else if (reconciled.message) safetyMessage = String(reconciled.message);
      }
      if (restConnected && (manual || !state.streams?.privateConnected || !state.streams?.publicConnected)) {
        await send({ type: 'CONNECT_STREAMS' });
        await new Promise(resolve => window.setTimeout(resolve, 700));
        state = await send({ type: 'GET_STATUS' });
      }
      const position = await send({ type: 'GET_POSITION' });
      const connection = el('ds-connection-detail');
      if (connection) connection.textContent = `REST API: ${restConnected ? 'Connected' : 'Disconnected'} · Private WS: ${state.streams?.privateAuthenticated ? 'Authenticated' : state.streams?.privateConnected ? 'Connected, not authenticated' : 'Disconnected'} · Public WS: ${state.streams?.publicConnected ? 'Connected' : 'Disconnected'}`;
      if (!restConnected) showError(`Delta REST connection failed. ${restError}`);
      else if (state.streams?.privateConnected && !state.streams?.privateAuthenticated) showError('REST API is connected, but the private WebSocket is not authenticated. Check API key permissions and reconnect.');
      else if (!manual) {
        const currentError = el('ds-error')?.textContent ?? '';
        if (currentError.startsWith('ERROR · Delta REST connection failed') || currentError.startsWith('ERROR · REST API is connected')) showError();
      }
      const lock = state.entryIntent;
      if (lock) {
        status(`ENTRY LOCKED · ${String(lock.side).toUpperCase()} · ${lock.phase}${safetyMessage ? ` · ${safetyMessage}` : '. Check Delta and reconcile in Settings.'}`);
        setBusy(true);
      } else {
        status(restConnected ? (state.streams?.privateAuthenticated ? 'Delta Demo connected · private stream authenticated' : 'Delta REST connected · stream reconnecting/not authenticated') : 'Delta Demo disconnected · check API credentials');
        setBusy(!restConnected);
      }
      let p = position.data;
      const protectionBox = el('ds-protection');
      if (protectionBox && !p) protectionBox.textContent = 'No open position — protection is not required.';
      if (p) {
        if (protectionBox) protectionBox.textContent = 'Position detected — reconciling exchange protection orders…';
        try {
          const sync = await send({ type: 'SYNC_STATE' });
          const syncErrors = sync.data?.errors ?? [];
          if (syncErrors.length) {
            showError(`Position/protection reconciliation: ${syncErrors.join(' | ')}`);
            if (protectionBox) protectionBox.textContent = `Protection NOT confirmed: ${syncErrors.join(' | ')}`;
          } else if (protectionBox && state.settings?.autoProtect && !state.settings?.manualOverride) {
            protectionBox.textContent = 'Position reconciliation completed without exchange errors. Protection status is reported below when verification completes.';
          } else if (protectionBox) {
            protectionBox.textContent = 'Position open — automatic protection is disabled or manual override is active.';
          }
          const latest = await send({ type: 'GET_POSITION' });
          p = latest.data ?? null;
          if (!p && protectionBox) protectionBox.textContent = 'No open position — protection is not required.';
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          showError(`Position/protection reconciliation failed: ${detail}`);
          if (protectionBox) protectionBox.textContent = `Protection status unavailable: ${detail}`;
        }
      }
      const node = el('ds-position');
      if (node) node.textContent = p
        ? `${Number(p.size) > 0 ? 'LONG' : 'SHORT'} ${Math.abs(Number(p.size))} contracts · entry ${p.entry_price}`
        : 'No open position';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      status('Refresh failed');
      showError(message);
    } finally {
      refreshInProgress = false;
      if (refreshButton) refreshButton.disabled = false;
    }
  }

  async function open(side: 'buy' | 'sell') {
    const label = side.toUpperCase();
    // Refresh the live position before showing a contextual risk warning.
    let currentPosition: any = null;
    try {
      const snapshot = await send({ type: 'GET_POSITION' });
      currentPosition = snapshot.data ?? null;
    } catch (error) {
      showError(`Could not verify the current position before submitting. ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const currentSize = Number(currentPosition?.size ?? 0);
    const qty = Number((await send({ type: 'GET_STATUS' })).settings?.defaultQuantity ?? 0);
    let warning = `Submit ${label} market order for ${qty} contracts?`;
    if (currentSize !== 0) {
      const currentSide = currentSize > 0 ? 'LONG' : 'SHORT';
      const opposing = (side === 'buy' && currentSize < 0) || (side === 'sell' && currentSize > 0);
      warning = opposing
        ? `WARNING: You currently have ${currentSide} ${Math.abs(currentSize)} contracts. A ${label} market order for ${qty} may reduce, close, or reverse that position depending on order size and Delta position mode. The resulting aggregate position will be re-protected.\n\nContinue?`
        : `You currently have ${currentSide} ${Math.abs(currentSize)} contracts. Another ${label} for ${qty} contracts will add to the existing exposure. Average entry price and total position size will change; protection will be recalculated for the aggregate position.\n\nContinue?`;
    }
    if (!window.confirm(warning)) return;
    setBusy(true);
    status(`Submitting ${label} market order…`);
    try {
      const result = await send({ type: 'OPEN_POSITION', payload: { side } });
      status(`${label} order accepted · exchange protection orders verified`);
      const p = result.data?.position;
      const node = el('ds-position');
      if (node && p) node.textContent = `${Number(p.size) > 0 ? 'LONG' : 'SHORT'} ${Math.abs(Number(p.size))} contracts · entry ${p.entry_price}`;
      await refresh();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      status(`${label} failed`);
      showError(message);
      await refresh();
      showError(message);
    }
  }

  const positionKey = 'delta_scalper_dock_position';
  chrome.storage.local.get(positionKey, (stored) => {
    const pos = stored?.[positionKey];
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      dock.style.left = `${Math.max(0, Math.min(pos.left, window.innerWidth - dock.offsetWidth))}px`;
      dock.style.top = `${Math.max(0, Math.min(pos.top, window.innerHeight - 44))}px`;
      dock.style.right = 'auto';
    }
  });
  el('ds-minimize')?.addEventListener('click', () => {
    const minimized = dock.classList.toggle('ds-minimized');
    const button = el('ds-minimize');
    if (button) { button.textContent = minimized ? '□' : '−'; button.setAttribute('aria-label', minimized ? 'Restore' : 'Minimize'); }
  });
  const dragHandle = el('ds-drag-handle');
  dragHandle?.addEventListener('pointerdown', (event) => {
    if ((event.target as HTMLElement).closest('button')) return;
    const pointer = event as PointerEvent;
    const rect = dock.getBoundingClientRect();
    const startX = pointer.clientX, startY = pointer.clientY;
    const originX = rect.left, originY = rect.top;
    dragHandle.setPointerCapture(pointer.pointerId);
    const move = (e: PointerEvent) => {
      const left = Math.max(0, Math.min(window.innerWidth - dock.offsetWidth, originX + e.clientX - startX));
      const top = Math.max(0, Math.min(window.innerHeight - 44, originY + e.clientY - startY));
      dock.style.left = `${left}px`; dock.style.top = `${top}px`; dock.style.right = 'auto';
    };
    const stop = () => {
      dragHandle?.removeEventListener('pointermove', move);
      dragHandle?.removeEventListener('pointerup', stop);
      dragHandle?.removeEventListener('pointercancel', stop);
      const r = dock.getBoundingClientRect();
      chrome.storage.local.set({ [positionKey]: { left: r.left, top: r.top } });
    };
    dragHandle.addEventListener('pointermove', move);
    dragHandle.addEventListener('pointerup', stop, { once: true });
    dragHandle.addEventListener('pointercancel', stop, { once: true });
  });
  el('ds-refresh')?.addEventListener('click', () => void refresh(true));
  el('ds-buy')?.addEventListener('click', () => void open('buy'));
  el('ds-sell')?.addEventListener('click', () => void open('sell'));
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'DELTA_STREAM_EVENT') {
      const event = message.payload;
      if (event?.socket === 'private' && event.type === 'authentication_failed') {
        showError('Private WebSocket authentication failed. REST may still be connected; check API key permissions and refresh.');
      } else if (event?.type === 'socket_error' || event?.type === 'disconnected') {
        const socketName = event.socket === 'private' ? 'Private' : 'Public';
        showError(`${socketName} WebSocket disconnected or encountered a socket error. Press Refresh to reconnect and verify status.`);
      } else if (event?.socket === 'private' && event.type === 'authenticated') {
        const connection = el('ds-connection-detail');
        if (connection) void refresh();
      }
    }
    if (message?.type === 'DELTA_PROTECTION_STATUS') {
      const p = message.payload;
      status(p?.ok ? `${p.trailing ? 'TRAILING ACTIVE' : 'PROTECTED'}: ${p.symbol}` : 'Protection update failed');
      const box = el('ds-protection');
      if (box && p?.ok && p.protection) {
        const levels = p.protection;
        box.textContent = [
          `${p.trailing ? 'Exchange-native trailing stop verified' : 'Exchange protection verified'} · ${p.symbol}`,
          `Requested SL: ${levels.stopLossPrice ?? 'Off'}`,
          `Requested TP: ${levels.takeProfitPrice ?? 'Off'}`,
          `Requested trailing distance: ${p.trailingDistance ?? 'Off'}`,
          `Stop order ID: ${p.stopOrderId ?? 'Off'} · Take-profit order ID: ${p.takeProfitOrderId ?? 'Off'}`,
        ].join('\n');
      } else if (box && !p?.ok) { box.textContent = 'Protection not confirmed. See the error details below.'; showError(p?.error ?? 'Unknown protection error'); }
    }
  });
  void refresh();
  window.setInterval(() => void refresh(), 30000);
})();
