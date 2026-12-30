# Delta Scalper 0.3.2 — Demo floating-entry package

This version replaces the floating dock's **Exit 50%** and **Close all** controls with **BUY** and **SELL** market-entry buttons. Entry orders are submitted by the extension through Delta's authenticated Demo REST API; the extension no longer depends on clicking Delta's native entry buttons.

## Floating trading controls

- BUY and SELL market-order buttons in the floating dock.
- Both buttons use the saved default quantity from Settings.
- Leverage is applied to the selected product when saved from Settings.
- The extension refuses a new entry if a position is already open for the selected product. Close the existing position manually on Delta before opening another with the dock.
- The extension requires auto-protection to be enabled, global manual override to be off, and at least one protection distance (SL, TP, or trailing) to be configured before it submits an entry.
- After Delta confirms the position, protection levels are calculated from Delta's actual average entry price and submitted as an exchange-hosted bracket.
- If bracket placement fails after a new position is confirmed, the extension attempts a reduce-only market close and reports the outcome. Always verify the position and bracket on Delta; do not assume a close succeeded without checking.
- Buttons are disabled in the active floating dock while an entry request is being processed. The background service worker also has a global BUY/SELL mutex, so simultaneous requests from separate tabs/frames cannot both submit. Before submission it checks both the live position and open orders, and blocks if any non-reduce-only, non-bracket entry order is already pending.

## 0.3.1 duplicate-entry safety fix

- Added a background-level mutex acquired synchronously before the first asynchronous operation. Only one BUY/SELL request can be processed at a time across tabs/frames handled by the same extension service worker.
- Added a preflight check for outstanding entry orders as well as the current position. This closes the race where two opposite-side requests both saw a temporarily flat position before the first market fill appeared in the position endpoint.
- The lock is released on both success and failure. If an order is accepted but the position is not confirmed, the extension reports that the user must check Delta and does not automatically submit the opposite side.

## 0.3.2 UI corrections

- Moved the risk-default save confirmation into the Instrument Risk Defaults section, directly below its Save button. API credential messages remain in the API credentials section.
- Added a persistent Show/Hide confirmation messages toggle. Hiding success confirmations does not hide errors.
- The floating dock now shows the SL/TP prices and configured trailing distance only after the background reports successful exchange protection submission.
- The dock display is a confirmed-price readout, **not horizontal chart lines**. Chart-line drawing and drag-to-modify remain unimplemented; this package does not pretend otherwise.

## Other implemented components

- Delta India Demo REST and public/private WebSocket connections.
- Fill handling from `v2/user_trades`, per-fill de-duplication and sequence-gap reconciliation.
- Real-time position lookup through `GET /v2/positions?product_id=...` after fills.
- Product lookup for product ID and tick size.
- Exchange-side bracket placement/update through `POST/PUT /v2/orders/bracket`.
- Stop loss and take profit calculated from the actual average position entry and rounded to product tick size.
- Exchange-native trailing distance passed as the bracket stop-loss `trail_amount`.
- Automatic protection for an existing position on reconciliation/startup when enabled.
- Persistent risk settings and one-minute Chrome alarm-based reconciliation while Chrome is running.

## Not implemented / not safe to claim complete

1. **Native Delta chart lines and drag-to-modify:** not included. The dock shows confirmed SL/TP prices in a text panel; it does not draw horizontal lines on the Delta chart. Delta's chart canvas/price-scale DOM is not a documented stable integration API. No pixel-to-price mapping is faked.
2. **Manual chart-line edit detection and per-position override tracking:** not fully implemented. Do not assume dragging/editing a native Delta line will be detected and persisted as a per-position override.
3. **Protection for a position opened while Chrome is fully closed:** the extension cannot detect a new position in real time while it is not running. Existing exchange-hosted brackets remain managed by Delta.
4. **Trailing behaviour:** the configured trailing distance is sent to Delta's native bracket API. Its actual behaviour still needs to be verified with Demo orders and order snapshots.
5. **Multiple positions/lots:** the entry controls intentionally refuse to add to or reverse an existing position for the selected product. Delta's aggregate position remains the source of truth.
6. **Production readiness:** not production-ready until the Demo test plan below is completed. Do not change the endpoints to production just because the TypeScript check passes.

## Setup

1. Extract this source package into your project folder (or replace the corresponding source files).
2. Open PowerShell in the project folder and run:

   ```powershell
   npm install
   npm run build
   npm test
   ```

3. Open `chrome://extensions`, enable Developer mode, and load/reload the unpacked extension from the project's `dist` folder.
4. Save **Demo** API credentials in Settings. Never paste credentials into chat or commit them to source control.
5. Configure the selected product, default quantity, leverage, SL distance, TP distance and/or trailing distance.
6. Enable **Automatically protect new and existing positions**, keep global manual override OFF, and save settings.
7. Confirm the product and settings are correct. Use BUY or SELL in the floating dock only on Demo.

## Demo test checklist

- Confirm the dock shows BUY and SELL and no longer shows Exit 50% or Close all.
- Confirm the risk-save confirmation appears inside Instrument Risk Defaults, and the Show/Hide toggle works after reopening Settings.
- Confirm the dock displays SL/TP prices and trailing distance only after successful protection submission. This is not a chart-line test; chart lines are not implemented.
- With quantity set to zero, confirm both entry buttons are rejected without submitting an order.
- With auto-protection disabled or no protection distances configured, confirm both entry buttons are rejected.
- With a small Demo quantity and valid protection settings, click BUY and verify one market order is submitted.
- Verify the confirmed average entry price is used for SL/TP and that the bracket appears on Delta.
- Repeat with SELL after the first position is fully closed.
- Confirm a second entry is blocked while a position is already open.
- Simulate or observe a bracket API failure and verify the emergency reduce-only close attempt and resulting position on Delta.
- Verify configured leverage on the Delta product before entering.
- Close Chrome after a bracket exists and verify the exchange-hosted bracket remains active on Delta.

## Safety notes

- This package uses Delta India **Demo** REST and WebSocket endpoints only.
- BUY/SELL submit market orders. They are real trading actions on the Demo account; test with the smallest permitted quantity.
- Auto-protection must be explicitly enabled and configured before the entry controls will submit orders.
- Verify every fill, bracket and emergency-close outcome directly on Delta.
- Chrome MV3 service workers can be suspended. Alarms improve recovery while Chrome is running but do not make the extension an always-on server.
- `chrome.storage.local` is not a hardware-backed secret vault. Use a dedicated API key with minimum permissions and no withdrawal permission.


## v0.3.3 safety update (build verification pending)

- Floating extension BUY/SELL controls are the supported managed-entry path. Delta's native page buttons are not intercepted or coordinated; do not use them for entries while using the extension controls.
- Entry intent is persisted before order submission and uses a unique `client_order_id`. Ambiguous submission/fill/protection outcomes retain a safety lock across service-worker restarts.
- Settings provides a reconciliation action that checks the current Delta position and open entry orders before clearing an old safety lock. Manually verify the Delta UI before clearing.
- Delta bracket API does not accept a fixed stop price and trailing amount together in the same stop-loss leg. Configure either fixed SL or trailing SL; TP can accompany either.
- Actual draggable chart lines are not implemented in this build. The floating panel reports protection status/prices; verify the live bracket on Delta.
- This source has not yet passed a dependency-backed TypeScript/Vite build in this environment because `npm ci` timed out. Keep it on Demo only until built and tested locally.
