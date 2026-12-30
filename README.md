# Delta Scalper One-Click

A Chrome/Edge extension for one-pair-at-a-time crypto scalping on Delta Exchange (India). Press one key or button and a market order goes out. Every click becomes its own row with its own stop-loss, take-profit and trailing stop. Layout and trailing behavior follow TradingToolX.

**Demo first.** Live trading is off until you switch it on in Settings. Nothing here has run against a real Delta account yet (see "Status").

## Install
```
npm install
npm run build
```
1. Chrome: `chrome://extensions`. Edge: `edge://extensions`.
2. Turn on Developer mode, choose **Load unpacked**, pick the `dist` folder.
3. Open the extension's **Settings** page.
   1. Save Demo API credentials with a passphrase (stored encrypted; you unlock once per browser session).
   2. Set risk limits and check the shortcuts.
4. Open a Delta trading page, for example `.../trade/BTC/BTCUSD`. The panel appears. Press the gear (or `A`) and set the pair's RISK, SL, TP, TRAIL and MTRAIL.
5. Click **ARM** (or press Space), then use the keys below.

Use a **trade-only** API key (no withdrawals) and whitelist your IP on Delta.

## Shortcuts (remappable in Settings)
| Key | Action |
|---|---|
| Space | Arm / disarm entries |
| ↑ / ↓ | Buy / Sell (only while armed) |
| X / Shift+X | Close last row / first row |
| C | Close all |
| R | Reverse (close all, then enter the opposite side) |
| T / Shift+T | Manual trail, all rows / latest row only |
| A | Config panel |

Keys are ignored while you type in an input, and holding a key never repeats an action.

## How it works
- **Quantity** = floor(risk ÷ (SL points × contract value)). It is an estimate. Slippage or a gap can lose more.
- **Each click** is a separate row. SL and TP are reduce-only orders on Delta, sized to that row and priced from that row's own fill.
- **Auto trail** (TradingToolX style): nothing moves until profit reaches TRAIL points. After that SL = price − TRAIL, only ever upward for a long (downward for a short).
- **Manual trail:** SL = price − MTRAIL when you press T, only if that improves the stop.
- **Opposite entries are blocked** while rows are open (Delta nets positions). Use Reverse.
- **Safety:** a failed stop-loss raises a red alert with Retry and Close. The tool never closes a position on its own after a failure. A timed-out order is looked up by its client ID and never resent.

## Limits you should know
- Stops live on Delta and survive a browser close. **The trailing movement does not.** If the browser or extension stops, the stop stays where it was.
- Delta nets positions per pair, so a close on one row could, in a rare race, reduce another row's size. The tool reconciles and warns when the exchange size differs from the rows.
- One pair at a time.

## Status
- `npm run build` and `npm test` pass (75 tests, including a fake-exchange engine suite).
- **Verified on Delta Demo:** the engine, REST client and streams passed a 23-check end-to-end run (`npx vite-node scripts/e2e-demo.ts`). Details are in `design.md` section 14.
- **Not yet verified:** the on-page panel and Settings page in a real browser, Edge, and anything on Live. The individual API tests can be rerun with `node scripts/spikes/spikes.mjs s1` (also s2, s3, s4, cleanup) after creating `.env.local`:
  ```
  DELTA_API_KEY=your-demo-key
  DELTA_API_SECRET=your-demo-secret
  ```
  The spikes refuse to run against a non-testnet URL. `.env.local` is git-ignored.
- Settings > Display offers an INR display conversion at a rate you enter. The account itself settles in USD.

## Project layout
`src/core` pure logic (sizing, trail, risk) · `src/engine` order and row logic · `src/background` worker, REST, WebSocket, vault · `src/overlay` the on-page panel · `src/settings` Settings page · `tests` unit and engine tests · `.kiro/specs/one-click-scalper` requirements, design, tasks · `docs/archive` notes from the old v0.x code (tag `v0.4.2-legacy`).
