# Delta Scalper v0.3.6 — native trailing lifecycle update

## What changed

- Replaced the filled-position bracket edit path with individual exchange stop orders using `POST /v2/orders` and `PUT /v2/orders`.
- A configured trailing distance is sent as Delta's native `trail_amount` in BTCUSD price units. The amount is signed according to the protective order side (sell-side negative, buy-side positive), matching Delta's published REST client implementation.
- Stop-loss and take-profit legs are reduce-only orders sized to the current net position. The stop is native/exchange-managed; the browser does not need to calculate each trailing tick.
- The extension retains the child order IDs/client IDs, updates existing legs when position size/settings change, verifies the legs against Delta's active stop-order response, and cancels the saved legs when reconciliation sees the position flat.
- When trailing distance is enabled, it takes precedence over the fixed SL distance; the fixed SL field is not sent at the same time. TP can remain enabled.
- UI status now distinguishes `TRAILING ACTIVE` from a failed/unconfirmed protection request and displays order IDs.

## Important limitations

- This update is not a guarantee of OCO behaviour. Both legs are reduce-only, so a leftover leg should not reverse the account, but the extension's flat-position reconciliation is responsible for cancelling stale protection after a manual/TP/SL close.
- Chrome alarms and WebSocket reconciliation require Chrome to be running. Once placed, Delta hosts the stop order; a new position opened while Chrome is closed is not detected until the extension resumes.
- Delta Demo behaviour must be tested with a tiny position. Verify the stop order's `trail_amount`, signed direction, `reduce_only`, state and size in Delta before any live use.
- No claim is made that chart drag-lines are implemented.
