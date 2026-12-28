# Delta Scalper v0.3.8 — protection verification fix

## What changed

- Stop-loss, native trailing-stop, and take-profit verification now first use Delta's documented lookup endpoint: `GET /v2/orders/client_order_id/{client_oid}`.
- The lookup retries briefly to allow order indexing to catch up, then falls back to the product open-order list.
- The old filtered `all_stop` query is no longer the primary verification source.
- Existing protection legs retain their client order IDs when being updated.
- Trailing distance remains the active stop mechanism whenever it is greater than zero. The fixed stop-loss distance is not sent as a second SL order.
- Protection verification errors do not cause an automatic market close of the entire net position. They leave the position in place and report that protection needs manual checking.

## Important

This source has not been tested against the user's live or Demo Delta account. Build locally, load the new `dist`, and verify order IDs, reduce-only status, side, size, trail amount and actual position state in Delta Demo before any live use.
