## v0.3.9 — exchange confirmation reliability

- Uses the order object and exchange-assigned ID returned directly by Delta POST/PUT responses before attempting secondary lookups.
- Falls back to GET-by-order-ID and client-order-ID reconciliation only when the submit response is incomplete.
- Adds a 12-second REST request timeout, including response-body reading, so the UI cannot remain indefinitely at its initial waiting message.
- A delayed order-list index is no longer treated as proof that a successfully submitted order was rejected.

## v0.3.9 — exchange confirmation reliability

- Uses the order object and exchange-assigned ID returned directly by Delta POST/PUT responses before attempting secondary lookups.
- Falls back to GET-by-order-ID and client-order-ID reconciliation only when the submit response is incomplete.
- Adds a 12-second REST request timeout so protection status cannot remain indefinitely at the initial waiting message.
- Does not treat a delayed open-order index as proof that a submitted order was rejected.

# Delta Scalper

## v0.3.7 — multiple-entry warning and aggregate protection

- Allows another BUY or SELL while a position already exists.
- Allows opposite-side entries; Delta's net position behaviour may reduce, close, or reverse the current position depending on size and account position mode.
- The floating panel displays a confirmation warning with current side/size and requested quantity before adding to or opposing existing exposure.
- Existing pending entry orders no longer block another entry. Extension submissions are still serialized to prevent two rapid extension clicks from racing.
- After each confirmed fill, protection is recalculated from Delta's actual aggregate position size and average entry price.
- If aggregate protection cannot be verified, the extension does not automatically close the entire net position, because that could unintentionally close exposure from earlier entries. It raises a critical warning instead.

## v0.3.6 — native trailing lifecycle

Trailing is delegated to Delta's native stop-order engine using the configured absolute `trail_amount`. It is not a local browser-side trailing loop. The active protective stop is an individual stop order; updates target that child order's ID through `PUT /v2/orders`. A verified active-order snapshot is required before the extension reports `TRAILING ACTIVE`.

When trailing distance is non-zero it is the selected stop method; fixed SL distance is not submitted simultaneously. Take-profit is a separate reduce-only order. Demo validation is mandatory before live use.


## v0.3.8 protection verification fix

- Verify stop/TP orders using Delta's documented `GET /v2/orders/client_order_id/{client_oid}` lookup, with short retries before falling back to the open-order list.
- Avoid false take-profit verification failures caused by relying only on a filtered stop-order query.
- Protection failures do not trigger an automatic market close of the aggregate position. Check Delta manually if the extension reports protection unconfirmed.
- Native trailing remains the stop-loss mechanism when trailing distance is greater than zero; the fixed SL distance is not submitted as a second competing stop.


## v0.4.0 recovery fixes

See `PROTECTION_RECOVERY_v0.4.0.md` for the protection pending-order recovery, flat-position status, safety-lock reconciliation, and extension-context recovery changes.
