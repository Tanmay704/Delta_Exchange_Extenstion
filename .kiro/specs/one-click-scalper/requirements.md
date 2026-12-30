# Requirements: One-Click Scalper for Delta Exchange (v1.0 rebuild)

## Introduction
A Chrome/Edge (Manifest V3) extension for one-pair-at-a-time crypto scalping on Delta Exchange (India). The user presses one key or button and a market entry is sent with predefined protection. The UI and workflow follow TradingToolX (an Indian options one-click tool), reduced to what crypto scalping needs.

This is a rebuild. The existing v0.4.2 code is a reference only. Modules may be reused after review (see design.md, "Reuse map").

Trades last seconds to a few minutes. Priorities, in order: **safety, reliability, speed**.

## Glossary
- **Entry row**: one BUY/SELL click and everything that belongs to it: size, average fill price, its own SL order, TP order and trail state.
- **Point**: one unit of price (for example 1 USD on BTCUSD). All distances are in points.
- **Armed**: the extension accepts trading shortcuts only while armed.
- **LTP**: last traded price from the public WebSocket.
- **Engine**: the background logic that places orders and moves trailing stops.

## Requirements

### R1. One pair at a time
**User story:** As a scalper I trade one pair at a time and want the tool to follow it.
1. The extension SHALL use the pair shown on the active Delta tab as the active pair.
2. WHEN the user changes pair, the extension SHALL load that pair's preset (risk amount, SL, TP, TRAIL, MTRAIL, leverage) within 200 ms and disable entries until product data is ready.
3. IF the active pair has an open position or open entry rows AND the user switches to a different pair, THEN the extension SHALL show a warning and keep managing the old pair's rows until they are closed.
4. The extension SHALL refuse to open a position in a second pair while rows exist in the first.

### R2. One-click entry
1. WHEN the user presses BUY or SELL (button or key) while armed, the extension SHALL send exactly one market order for the quantity computed in R3.
2. The click path SHALL perform no REST read calls. It SHALL use only cached data (product metadata, LTP, settings, risk status).
3. IF the cache is stale (price older than 3 s, or WebSocket disconnected), THEN the extension SHALL reject the click and show the reason.
4. Each order SHALL carry a unique `client_order_id`.
5. A second click in the same direction SHALL add a new entry row (see R5).
6. The UI SHALL acknowledge the click within 50 ms (button state change), before any network response.
7. Two rapid clicks SHALL both be accepted. Each reserves its row synchronously (so risk limits see it) and then runs its network calls concurrently.
8. WHEN rows are open in one direction, an entry in the opposite direction SHALL be rejected with a message to use Reverse or close first. Delta nets positions, so an opposite order would silently reduce the existing rows.

### R3. Risk-based quantity
1. The user SHALL set a **risk amount** per pair.
2. The extension SHALL compute: `contracts = floor(risk / (SL points × contract_value))`.
3. IF the result is below 1, THEN the extension SHALL reject the entry and show the minimum risk needed.
4. The extension SHALL cap `contracts` at a user-set maximum per entry.
5. The extension SHALL support an optional **fixed quantity** mode that bypasses R3.2.
6. The risk estimate SHALL be labelled as an estimate. Slippage and stop gaps can exceed it.
7. The account settles in USD. Version 1 works in USD. Settings offers a display-only INR conversion at a user-entered rate (no external rate source, no extra network calls). Conversion happens at the UI boundary only, so it adds no engine latency.

### R4. Protection on every entry row
1. WHEN an entry fills, the extension SHALL immediately submit, in parallel, a reduce-only stop-loss order and (if TP > 0) a reduce-only take-profit order sized to that row.
2. SL and TP prices SHALL be calculated from that row's own average fill price and rounded to the product tick size.
3. SL and TP orders SHALL live on the exchange, so they remain active if the browser closes.
4. IF protection is not confirmed within 3 s of the fill, THEN the extension SHALL show a critical alert on the row and offer one-click retry and one-click close. It SHALL NOT close the position automatically.
5. SL distance SHALL be mandatory. An entry with SL = 0 SHALL be rejected.

### R5. Separate rows with own SL and TP
1. Every entry SHALL appear as its own row: `#`, side, size, average, LTP, SL, TG, P/L, and a close button.
2. The user SHALL be able to edit a row's SL and TG with +/- steppers. Each step SHALL equal one tick (configurable).
3. An edit SHALL update the exchange order for that row only.
4. Hovering the size SHALL show the net position size on the exchange.
5. The header SHALL show Booked P/L, MTM (open P/L), and the open row count. P/L SHALL be shown in points or in money (user setting).

### R6. Auto trail (TradingToolX style)
1. WHEN TRAIL > 0 for a row, the extension SHALL not move the SL until `LTP − entry ≥ TRAIL` (long) or `entry − LTP ≥ TRAIL` (short).
2. After activation the new SL SHALL be `LTP − TRAIL` (long) or `LTP + TRAIL` (short).
3. The SL SHALL only move in the profitable direction. It SHALL NEVER loosen.
4. Each row SHALL be trailed independently.
5. SL updates SHALL be throttled to at most one in-flight edit per row, with the latest target winning, and a minimum move of one tick.
6. IF the browser or worker is stopped, the last confirmed SL on the exchange SHALL remain in force. The UI SHALL state this on the Settings page.

### R7. Manual trail
1. WHEN the user presses the manual trail key, the extension SHALL set each row's SL to `LTP − MTRAIL` (long) or `LTP + MTRAIL` (short), but only if that is better than the current SL.
2. A Shift variant MAY apply it to the most recent row only (decision in design.md).
3. The key SHALL be one fixed key. The documentation SHALL not mix key names.

### R8. Exits
1. Close row: close one row at market (reduce-only) and cancel its SL and TP.
2. Close last, close first, and **close all** SHALL be available by button and key.
3. **Reverse**: close all rows, then open one new entry in the opposite direction using the current preset.
4. A close action SHALL send its requests in parallel where safe and SHALL NOT wait for verification before showing "sent".
5. Close all SHALL work even when the cache is stale, using a live REST fallback.

### R9. Keyboard shortcuts
1. Default keys: `↑` buy, `↓` sell, `X` close last row, `Shift+X` close first row, `C` close all, `R` reverse, `T` manual trail, `A` open config panel, `Space` arm or disarm.
2. Every key SHALL be remappable.
3. Shortcuts SHALL NOT fire while focus is in an input, textarea, select or editable element.
4. The extension SHALL stop the key event from reaching the Delta page when it handles it, to avoid chart panning or hotkey clashes.
5. Trading shortcuts SHALL be inactive until the user arms the tool. Close and cancel shortcuts SHALL work even when disarmed.
6. The armed state and last action SHALL be visible at all times.

### R10. Risk limits
1. **Daily max loss**: WHEN realized plus open loss for the day reaches the limit, the extension SHALL block new entries until the next day or manual override with confirmation.
2. **Max total risk** across open rows. An entry that would exceed it SHALL be rejected.
3. **Max open rows** per pair.
4. Limits SHALL persist across restarts and be evaluated from the cache with no REST call on the click path.

### R11. Reliability and recovery
1. The engine SHALL survive service worker restarts. Rows, pending intents and order IDs SHALL be persisted before each exchange call.
2. On startup and on reconnect, the engine SHALL reconcile persisted rows against exchange positions and open orders. It SHALL report differences. It SHALL NOT change orders silently.
3. Orphaned SL/TP orders (no matching position) SHALL be listed with a one-click cancel.
4. A position with no row (opened elsewhere) SHALL be shown as "untracked" with one-click adopt (create a row with default SL/TP) or close.
5. WebSocket loss SHALL be indicated within 2 s. Entries SHALL be blocked while price data is stale. Exits SHALL remain available.
6. Reconnects SHALL use exponential backoff, resubscribe, and rebuild the cache from REST.
7. The tool SHALL handle HTTP 429 using `X-RATE-LIMIT-RESET`. It SHALL queue low-priority edits (trailing) and never delay entries or exits.
8. Ambiguous order outcomes (timeout, unknown response) SHALL be resolved by lookup by `client_order_id` before any retry. The tool SHALL NOT resend an entry blindly.

### R12. Security
1. API key and secret SHALL be read and used only in the background service worker. Page scripts SHALL never receive them.
2. The secret SHALL be stored encrypted at rest with a passphrase. The unlocked key SHALL be kept only in `chrome.storage.session` (memory).
3. The background SHALL accept messages only from this extension's own pages and from content scripts on allowed Delta origins. It SHALL validate each message's shape.
4. Host permissions SHALL list only the Delta REST and WebSocket origins. Unused permissions (`activeTab`) SHALL be removed.
5. Secrets SHALL never appear in logs, errors, or the CSV export.
6. The overlay SHALL use a closed Shadow DOM and send no data to third parties. The extension SHALL make no network calls except to Delta.
7. Production trading SHALL require an explicit switch in Settings and a confirmation. A red **LIVE** badge SHALL be visible on the overlay when connected to production.
8. Settings SHALL recommend a trade-only API key with IP whitelisting and no withdrawal permission.

### R13. Performance targets
Measured from keypress to the exchange acknowledging the order, on the user's network.
1. Extension overhead (keypress to request sent): p95 ≤ 30 ms.
2. Protection orders submitted ≤ 20 ms after fill is known.
3. The overlay SHALL stay responsive (no frame over 50 ms) with 10 rows and a 10 updates/s price stream.
4. The UI SHALL show per-stage timings (click, sent, acked, protected) for the last trade.

### R14. User interface
1. Overlay on the Delta page, dark theme, compact, draggable, and collapsible. Layout follows TradingToolX: header (pair, LTP, BUY, SELL, utility icons), stats bar (Booked P/L, MTM, Open rows), rows table.
2. A config panel (key `A`) with the fields: RISK, QTY MODE, SL, TP, TRAIL, MTRAIL, LEVERAGE, SLIPPAGE LIMIT, with sliders and +/- steppers.
3. Optional pop-out window later (not v1).
4. Status line showing connection state, armed state, environment (DEMO or LIVE) and last error.
5. Accessible colors for buy, sell, profit and loss. Font sizes readable at the compact size.

### R15. Logs and export
1. The extension SHALL keep a local trade log (entries, exits, edits, errors, timings).
2. The user SHALL export it as CSV. The export SHALL contain no credentials.

### R16. Browser support
1. The extension SHALL work in Chrome 116+ and Microsoft Edge (Chromium) 116+.
2. The build SHALL use only APIs available in both.

## Out of scope for v1
Breakeven (BE), multiple sets, multi-pair trading, option strategies, tick charts, trigger or stop-entry orders, order slicing and merging, pop-out window, automated strategies and signals.

## Open questions
1. ~~Settlement currency~~ Answered: USD. INR is display-only.
2. ~~Shift variant of manual trail~~ Answered: yes, Shift+T applies to the latest row only.
3. Whether Delta accepts several reduce-only stop orders whose total exceeds the net position (Spike S1). The answer decides between the exchange-hosted per-row design and the fallback in design.md.
