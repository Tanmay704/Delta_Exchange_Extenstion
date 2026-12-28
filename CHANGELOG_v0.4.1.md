# Delta Scalper v0.4.1 — immediate native trailing SL

## Protection behaviour
- Fresh installs default to a 10 price-point native trailing stop.
- Existing v0.4.0 settings are migrated once to `stopLossDistance = 0` and `trailingDistance = 10`; other saved settings are preserved.
- Trailing is submitted immediately from the current market price using Delta's native `trail_amount` order. The extension does not wait for a profit activation threshold.
- When trailing is enabled, it is the only SL leg; the fixed-SL distance is ignored. Take-profit remains independent.
- The trailing distance remains editable in Settings. Saving settings reconciles an already-open position to the newly saved trailing distance.
- Existing native SL leg is reconciled by the protection manager; no second intentional SL leg is added.

## Validation limits
- JSON manifests and package lock parse successfully.
- `npm ci` timed out in this environment, so `npm run build` and `npm test` could not be run.
- Delta Demo API order creation/edit/reversal behaviour has not been exercised. Install and test with Demo funds first; verify the single reduce-only SL on Delta before relying on it.
