# Delta Scalper v0.3.5 — build status

## Changes in this source update
- Added a Refresh button to the floating Delta Scalper panel.
- Refresh checks Delta Demo REST authentication separately from private/public WebSocket state.
- Refresh requests stream reconnection when a socket is down; connection states are labelled separately rather than showing a generic connected/disconnected value.
- Added a refresh action and detailed connection status to the extension popup.
- Fixed the popup's incorrect `response.connected` check; background status is returned in `response.streams`.
- Added a persistent, scrollable, wrapping error area to the floating panel so long API errors are readable.
- WebSocket disconnect and authentication-failure events are surfaced in the panel.
- Error messages from trading/protection actions are not silently cleared by routine polling; manual Refresh clears the previous message before rechecking.
- Routine status polling interval changed to 30 seconds.
- Version metadata updated to 0.3.5.

## Verification
- TypeScript syntax transpilation: passed for 23 TypeScript files.
- Full `tsc --noEmit`: not completed because local dependencies/type packages (`@types/chrome`, `vitest`) are not installed.
- `npm ci`: timed out in this environment; no successful dependency installation.
- Vite production build: not run.
- Live Delta Demo REST/WebSocket connection: not tested from this environment.

## Known limitations carried forward
- Actual TradingView chart SL/TP lines and drag-to-modify exchange orders are not implemented/verified.
- Simultaneous fixed SL plus trailing SL is not supported by the current Delta bracket API request shape; settings currently reject this combination.
- Full live Demo order lifecycle and duplicate-entry/restart scenarios remain unverified.

Use Demo only. Do not treat this source package as a verified production build until `npm ci`, `npm run build`, `npm test`, and live Demo lifecycle tests pass.
