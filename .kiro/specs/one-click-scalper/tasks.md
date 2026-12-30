# Tasks: One-Click Scalper

Each phase ends with `npm run build` and `npm test` passing, then a Demo test. Nothing runs against Live until all phases pass.

## Phase 0. Baseline and spikes
- [x] 0.1 Run `npm ci`, `npm run build`, `npm test` on the current code and record the result.
- [x] 0.2 Move old release notes into `docs/archive/`. Tag the current commit `v0.4.2-legacy`.
- [x] 0.3 Spike S1: multiple reduce-only SL/TP on one net position (Demo). Record behavior. _Requirements: R4, R5_
- [x] 0.4 Spike S2: fill price in the order response, `user_trades` timing. _R2, R4_
- [x] 0.5 Spike S3: trigger price source for stops. _R4, R6_
- [x] 0.6 Spike S4: round-trip time, worker keep-alive in Chrome and Edge. _R13, R16_
- [x] 0.7 Spike S5: stop-order edit fields. _R5, R6_
- [x] 0.8 Update design.md with the spike results. Choose main design or the section 7 fallback.

## Phase 1. Foundation
- [x] 1.1 New project layout: `background/`, `overlay/`, `settings/`, `shared/`, `engine/`.
- [x] 1.2 Types and message schema with runtime validation. _R12.3_
- [x] 1.3 Vault: passphrase encryption, `storage.session` unlock. _R12.2_
- [x] 1.4 API client: cached signing key, timeouts, 429 handling with reset header, priority queue (entries and exits first), redaction. _R11.7, R12.5_
- [x] 1.5 WebSocket manager: public price feed, private orders/positions/fills, heartbeat, backoff, resubscribe, staleness flag. _R11.5, R11.6_
- [x] 1.6 Cache: product meta, LTP, position, open orders, risk status.
- [x] 1.7 Manifest: minimal permissions, Chrome and Edge 116+. _R12.4, R16_
- [x] 1.8 Unit tests for 1.2 to 1.6.

## Phase 2. Entry engine
- [x] 2.1 Sizing module (risk to contracts, caps, minimum-risk message). _R3_
- [x] 2.2 Per-pair serial queue. _R2.7_
- [x] 2.3 Entry flow: validate from cache, persist, market order, fill detection. _R2, R11.8_
- [x] 2.4 Parallel SL and TP placement from the row's own average. _R4_
- [x] 2.5 Protection timeout alert, retry and close actions. _R4.4_
- [x] 2.6 Persistence and restart recovery of rows. _R11.1_
- [x] 2.7 Fake-exchange tests: success, timeout, duplicate fill, protection failure, restart mid-flow.

## Phase 3. Rows, exits, trail
- [x] 3.1 Row manager and P/L calculation (points and money). _R5_
- [x] 3.2 Row edits (SL, TG +/-). _R5.2, R5.3_
- [x] 3.3 Auto trail engine with activation, never-loosen, throttling, backoff. _R6_
- [x] 3.4 Manual trail. _R7_
- [x] 3.5 Close row, close first and last, close all, reverse. _R8_
- [x] 3.6 Reconciler: startup, reconnect, periodic, orphan and untracked handling. _R11_
- [x] 3.7 Risk limits: daily max loss, max total risk, max rows. _R10_
- [x] 3.8 Unit and fake-exchange tests, including trail edge cases from the TradingToolX examples (buy at 100, SL 96, trail 5: no move at 104, SL 100 at 105, 101 at 106, no move when price falls back).

## Phase 4. Overlay UI
- [x] 4.1 Shadow DOM overlay shell: draggable, collapsible, position remembered. _R14.1_
- [x] 4.2 Header: pair, LTP, BUY and SELL, utility icons, status line (connection, armed, DEMO/LIVE). _R14.4, R12.7_
- [x] 4.3 Stats bar and rows table with inline SL/TG steppers and per-row close. _R5_
- [x] 4.4 Config panel (key A) with sliders and steppers, per-pair presets. _R1.2, R14.2_
- [x] 4.5 Keyboard handler: arming, remapping, focus guards, event capture. _R9_
- [x] 4.6 Alerts for protection failure, stale feed, risk blocks. _R4.4, R11.5_
- [x] 4.7 Stale content script detection with a refresh prompt.
- [x] 4.8 Per-stage timing display. _R13.4_

## Phase 5. Settings and logs
- [x] 5.1 Settings page: credentials and unlock, environment switch with confirmation, risk limits, shortcut map, currency. _R12, R10, R9.2_
- [x] 5.2 Trade log and CSV export without secrets. _R15_
- [x] 5.3 Setup guidance: trade-only key, IP whitelist, no withdrawal. _R12.8_

## Phase 6. Hardening and release
- [ ] 6.1 Full Demo test pass against every requirement. Record results.
- [x] 6.2 Measure latency against R13. Optimize the biggest stage.
- [ ] 6.3 Test in Chrome and Edge.
- [ ] 6.4 Security review: message validation, redaction, permissions, vault.
- [ ] 6.5 Write README (install, setup, shortcuts, known limits) and a short Live-readiness checklist.
- [ ] 6.6 Decision gate: user signs off on Demo results before enabling the Live switch.

## Later (not in v1)
Breakeven, trigger orders, order slicing, pop-out window, tick chart, per-pair multiple presets.
