# Delta Scalper v0.4.0 — protection recovery and status fixes

## Fixes
- A flat position now renders `No open position — protection is not required` instead of leaving the initial `waiting for exchange confirmation` placeholder on screen.
- On refresh, an existing position triggers a REST-backed reconciliation of protection; the UI no longer treats a stale placeholder as a live status.
- A `protection_failed` entry lock is automatically reconciled after the 60-second safety hold, but only cleared when Delta confirms both zero position and zero open orders. Any remaining order (including orphaned reduce-only SL/TP/trailing orders) keeps the lock in place.
- Manual safety-lock clearing now applies the same strict position-and-all-orders check for any ambiguous entry phase.
- A pending protection request from v0.3.9 that remained stored with order ID `0` and no timestamp is treated as stale after a fresh client-order-ID lookup and open-order snapshot fail. A new client order ID is generated for a retry, avoiding a permanent deadlock.
- New pending protection requests have a timestamp and are not duplicated during the first 30 seconds while exchange visibility may still be delayed.
- Stale content scripts now show a clear instruction to refresh the Delta tab when the extension context has been invalidated. Popup and Settings show equivalent recovery guidance.

## Safety behaviour
- The extension does not automatically close a position when protection setup fails.
- It does not automatically clear `unknown` or `submitted` entry intents; those require manual reconciliation.
- It does not clear a lock while any open order remains.
- No live or Demo exchange order lifecycle was exercised in this build environment.

## Validation
- TypeScript source check performed with a temporary Chrome API ambient stub: passed.
- Full `npm run build` and `npm test` not run: dependency installation (`npm ci`) timed out in the build environment.
- Delta Demo API verification not performed. Rebuild locally and test with Demo funds only.
