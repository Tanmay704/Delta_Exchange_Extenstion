# Delta Scalper v0.3.4 — source package status

## Changes in this package
- Floating panel can be dragged by its title bar.
- Panel position is saved in `chrome.storage.local` and restored on page load.
- Minimize/restore is supported without removing the BUY/SELL controls from the page.
- Entry success messaging no longer claims exchange protection is confirmed merely because the bracket API request returned successfully. Requested levels are labelled as requested and the user is told to verify active protection on Delta.
- Version metadata is aligned at 0.3.4.

## Important limitations — not production-ready
- This is a source package, not a verified compiled extension build. Dependency installation timed out in the build environment; `npm run build` could not run because the local `node_modules` tree is incomplete (`@types/chrome` and `vitest/globals` are missing). Do not treat the package as build-verified.
- Actual TradingView chart SL/TP lines and drag-to-update are not implemented. `src/content/chart-overlay.ts` remains a placeholder because the live Delta chart API has not been verified.
- Delta's bracket schema rejects `stop_price` and `trail_amount` together. The app deliberately blocks simultaneous fixed SL + native trailing SL rather than sending a request that Delta rejects. A safe combined fixed-risk-boundary plus trailing implementation is not verified.
- Native Delta BUY/SELL controls are not intercepted. Use only the extension BUY/SELL controls for managed entries; avoid clicking the exchange's native entry buttons at the same time.
- Manual per-position protection override persistence and full end-to-end exchange lifecycle have not been validated against a live Demo account.

## Build locally
1. Extract this folder.
2. Run `npm ci`.
3. Run `npm run build` and `npm test`.
4. Load the generated `dist` folder in Chrome only after the commands pass.
5. Use Delta Demo credentials and verify open, protect, modify, close, reconnect, and duplicate-click scenarios before considering live use.
