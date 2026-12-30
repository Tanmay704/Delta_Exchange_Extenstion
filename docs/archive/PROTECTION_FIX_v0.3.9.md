# Delta Scalper v0.3.9 — exchange confirmation reliability

## Problem addressed
The extension discarded the order object returned by Delta after POST/PUT and then depended on a separate client-order-ID lookup plus an open-orders snapshot. A delayed/stale lookup could leave the UI at “Protection levels: waiting for exchange confirmation” or incorrectly mark a successfully accepted order as unconfirmed.

## Changes
- Keep and validate the order object returned directly by Delta POST/PUT, including the exchange-assigned order ID and latest state.
- Use GET `/v2/orders/{id}` and client-order-ID lookup only when the submit response is incomplete.
- Add a 12-second timeout to each REST request, including response-body reading, to surface a clear error instead of waiting indefinitely.
- No automatic emergency position close is added by this change.

## Validation
- TypeScript source check passed using the temporary Chrome API ambient stub.
- Full dependency-backed `npm run build` and `npm test` were not verified because `npm ci` timed out in this environment.
- No live or Demo Delta order was submitted during validation.
