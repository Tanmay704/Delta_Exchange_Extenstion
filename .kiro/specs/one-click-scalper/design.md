# Design: One-Click Scalper

## 1. Overview
A rebuild of the Delta Scalper extension into a TradingToolX-style one-click tool for crypto. Three parts:
- **Overlay UI** (content script, Shadow DOM) on Delta pages. It holds no secrets.
- **Background engine** (service worker). It holds credentials, the WebSocket connections, the cache, the order logic and the trail engine.
- **Settings page** for credentials, presets, risk limits, shortcuts, log export.

## 2. Overlay vs separate window
| | Overlay on the Delta page | Separate window |
|---|---|---|
| What it is | A panel injected into the Delta tab, floating over the chart. | A small extension window (`chrome.windows.create`, type popup) next to the browser. |
| Shortcuts | Work while you watch the chart, in the same tab. | Work only when that window has focus. After you click the chart, keys stop working. |
| Screen space | Covers part of the chart unless collapsed or moved. | No overlap. Can sit on a second monitor. |
| Lifetime | Reloads with the tab. A stale script after an extension update needs a page refresh. | Stays alive while open, independent of the Delta tab. |
| Risk | Page CSS or scripts could interfere (mitigated by Shadow DOM). | None from the page. |

**Decision:** overlay first, because scalping needs shortcuts that work while the chart has focus. A pop-out window can be added later using the same UI code.

## 3. Architecture
```
Delta tab                       Service worker (background)                Delta servers
┌──────────────┐  messages     ┌───────────────────────────────┐          ┌───────────┐
│ Overlay UI   │◄────────────►│ Router (validates sender+shape)│          │ REST      │
│ (Shadow DOM) │              │ Cache: product, LTP, position, │◄────────►│ public WS │
│ key handler  │              │        orders, risk status     │          │ private WS│
└──────────────┘              │ Entry engine  (serialized)     │          └───────────┘
Settings page ◄──────────────►│ Row manager + Trail engine     │
Popup (optional)              │ Reconciler, Rate limiter, Log  │
                              │ Vault (encrypted secret)       │
                              └───────────────────────────────┘
```
The overlay sends intents (`ENTER`, `CLOSE_ROW`, ...) and receives state snapshots and deltas. It never calls Delta.

### Keeping the worker alive
- The worker keeps the public and private WebSockets open and sends Delta's heartbeat/ping messages regularly. On Chrome 116+ (and Edge) WebSocket traffic extends the worker's life.
- A one-minute `chrome.alarms` alarm is the backup. It wakes the worker, checks sockets and runs reconciliation.
- State is persisted before every exchange call, so a restart loses nothing (R11).

## 4. Data model
```ts
interface Preset {            // per pair
  symbol: string;
  riskAmount: number;         // R3
  qtyMode: 'risk' | 'fixed';
  fixedQty: number;
  maxQtyPerEntry: number;
  sl: number; tp: number;     // points
  trail: number; mtrail: number;
  leverage: number;
}
interface EntryRow {
  id: string;                 // local uuid
  clientOrderId: string;      // entry
  productId: number; symbol: string;
  side: 'buy' | 'sell';
  size: number;               // contracts
  avgPrice?: number;          // from this entry's own fills
  state: 'sending' | 'filled' | 'protecting' | 'protected' |
         'protection_failed' | 'closing' | 'closed' | 'unknown';
  sl: { orderId?: number; clientOrderId: string; price: number };
  tp?: { orderId?: number; clientOrderId: string; price: number };
  trail: { distance: number; active: boolean; lastSentPrice?: number; inFlight: boolean };
  timings: { click: number; sent?: number; acked?: number; protected?: number };
  createdAt: number;
}
interface RiskStatus { dayKey: string; realizedPnl: number; openRisk: number; blocked: boolean }
```
Rows are persisted in `chrome.storage.local`, keyed by id, written before each exchange call.

## 5. Flows

### 5.1 Entry (hot path)
1. Key or button press. Overlay shows "sending" at once (R2.6) and sends `ENTER{side}`.
2. Router checks the sender and message shape.
3. Engine enqueues on the per-pair serial queue. In memory, no I/O:
   - armed? cache fresh? daily loss and total risk OK? max rows OK?
   - quantity = formula from R3 using cached contract value and the preset SL.
4. Persist the row (`sending`) with a new `clientOrderId`.
5. `POST /v2/orders` market order, `reduce_only=false`.
6. Read fill price. First use the average fill price in the POST response if present. Otherwise use the matching `user_trades` WebSocket fill by `client_order_id`. REST lookup is the last fallback.
7. On fill, in parallel: `POST` SL (stop-market, reduce-only) and `POST` TP (limit or stop-market, reduce-only), both sized to this row. Store order IDs.
8. Mark `protected` when both are acknowledged. If not within 3 s: `protection_failed` and an alert (R4.4).

The protection orders have to follow the fill, because reduce-only orders need an existing position. The unprotected gap is one network round trip. This replaces the earlier idea of attaching a bracket to the entry. A bracket attaches to the whole position, which conflicts with per-row SL and TP.

### 5.2 Trail engine
On every LTP update, for each `protected` row with `trail.distance > 0`:
1. `profit = side==buy ? LTP − avg : avg − LTP`. If `profit < trail`: do nothing (R6.1).
2. `target = side==buy ? LTP − trail : LTP + trail`, rounded to tick (round toward the safe side).
3. If `target` is better than the current SL by at least one tick and `!inFlight`: set `inFlight`, `PUT` the row's SL order, then clear `inFlight`. If the price moved meanwhile, recompute (latest wins).
4. On failure: retry with backoff, mark the row `trail_stalled` in the UI. The previous SL stays on the exchange.

Rate use (documented limit: 20,000 weight per 5 minutes, order edit = 5): at most 2 edits/second per row costs about 3,000 weight per row per 5 minutes in the worst case. Throttling and the one-tick minimum move keep this well within quota. The limiter reserves capacity for entries and exits.

Manual trail (T) uses the same edit path with `LTP ∓ MTRAIL` and the "never loosen" guard.

### 5.3 Exits
- **Close row:** in parallel, reduce-only market order of the row size and cancel of its SL and TP. Row goes `closing`, then `closed` when the position and orders confirm via WebSocket.
- **Close all:** cancel all open orders for the product (one call) in parallel with a reduce-only market order for the net size read from the cache. If the cache is stale, read the live position first.
- **Reverse:** Close all, wait for the position to read zero, then run the entry flow in the opposite direction.
- Exact ordering of cancel vs close, and what Delta does with leftover reduce-only orders, is confirmed in Spike S1.

### 5.4 Reconciliation
Run at startup, on WebSocket reconnect, every minute, and on demand. Compare persisted rows with exchange position size and open orders. Differences are shown, never silently fixed (R11.2). Orphans and untracked positions get the one-click actions in R11.3 and R11.4.

### 5.5 Ambiguous outcomes
A timeout or unknown reply sets the row to `unknown`. The engine looks up by `client_order_id` (REST and `user_trades`). It never resends the entry. The user sees the state and can resolve it.

## 6. Exchange-hosted versus tool-hosted trailing
- **Hard SL and TP are exchange-hosted.** If the browser closes, they keep working.
- **The trail moves the SL from the tool.** If the tool stops, the SL stays at its last value. It does not follow the price any more.
- Delta's native `trail_amount` order trails from the start, so it cannot give the "activate after profit = trail" behavior the user wants. That is why the trail runs in the tool.

## 7. Fallback if Spike S1 fails
If Delta rejects or mishandles multiple reduce-only stops on one net position:
- Keep one exchange-hosted **aggregate** protective stop for the whole position (a disaster stop).
- Track each row's SL and TP in the tool and send a reduce-only market order of that row's size when its level is hit.
- Trade-off: per-row SL and TP depend on the tool running. The aggregate stop still protects the account.

## 8. Security design
- **Vault:** secret encrypted with AES-GCM, key derived from the passphrase by PBKDF2 (high iteration count), stored in `storage.local`. After unlock the derived key or decrypted secret is held in `storage.session` only. The user unlocks once per browser session.
- **Signing** uses a cached `CryptoKey` (imported once). This also removes a per-request import cost.
- **Message router:** checks `sender.id === chrome.runtime.id` for extension pages and `sender.url` origin for content scripts. Rejects unknown types. Validates payload types and ranges.
- **Overlay:** closed Shadow DOM, no `innerHTML` with untrusted data, strict extension-page CSP.
- **Manifest:** host permissions only for Delta REST, public WebSocket and private WebSocket origins (demo and live). Remove `activeTab`. The content script matches only the Delta trading pages.
- **Environment guard:** default is Demo. Switching to Live needs typed confirmation. The LIVE badge is always visible.
- **Logging:** a redaction helper strips keys, secrets, signatures and headers.

## 9. Performance design
- Click path touches memory only: cached product, LTP, preset, risk status.
- Product metadata, contract value, tick size and leverage are loaded when the pair changes.
- Persistent `CryptoKey`. Keep-alive HTTP via `fetch` reuse. No extra `await` between validation and send.
- Parallel protection orders.
- UI updates are batched with `requestAnimationFrame`. The price stream is coalesced to the latest value per frame.
- Per-stage timings are recorded on every trade (R13.4).

## 10. Reuse map (existing code)
| Existing file | Plan |
|---|---|
| `delta/authentication.ts` | Reuse the idea. Cache the imported key. |
| `delta/api-client.ts` | Reuse after review. Add 429 handling, priority queue, redaction. |
| `background/websocket-manager.ts` | Reuse after review. Add heartbeat, sequence-gap handling, price channel. |
| `delta/protection.ts`, `background/service-worker.ts` | Rewrite. They are built around one aggregate bracket and heavy locks. |
| `content/delta-integration.ts` | Rewrite as the Shadow DOM overlay. |
| `settings/`, `popup/` | Rewrite on the new data model. |
| `trading/*` | Replace with the row manager, trail engine, risk module. |
| Docs `BUILD_STATUS_*`, `CHANGELOG_*`, etc. | Move to `docs/archive/`. |

## 11. Testing strategy
- **Unit tests:** sizing formula, tick rounding, trail rules (including activation and never-loosen), risk limits, key handling, redaction.
- **Engine tests with a fake exchange:** entry, fill, protection, partial failures, timeouts, duplicate fills, WebSocket gaps, worker restart mid-trade.
- **Demo-account manual test plan** for every requirement before any Live use.
- `npm run build` and `npm test` must pass before each phase is considered done.

## 12. Spikes (run on Demo before building on the assumption)
- **S1:** Do several reduce-only SL and TP orders coexist on one net position? What happens when one fires, and on close-all? Do leftovers cancel?
- **S2:** Does the market-order POST response include the average fill price? How soon does `user_trades` arrive?
- **S3:** Which price feed does the SL trigger on (last traded or mark) and which does the tool trail on? Use the same feed for both.
- **S4:** Measured round trip from the user's network, and WebSocket keep-alive behavior in Chrome and Edge.
- **S5:** Order edit semantics (`PUT /v2/orders`) for a stop order: field names, and whether the edit keeps the order's position in the book.

## 13. Implementation notes (added during build)
- **Close all** sizes its reduce-only order as the larger of the tracked rows and the streamed net size. Reduce-only orders cannot flip a position, so asking for more than is open is safe. It does not trust a possibly stale stream cache.
- **Price feed:** `trades` (last traded price) plus `ob_l1` (best bid/ask, 100 ms) on the public socket. Until the first real trade is parsed, the mid price is used so the UI is not blank. Spike S3 confirms the exact `trades` payload.
- **client_order_id** is at most 32 characters and must be unique across open orders (Delta docs). IDs are generated as prefix + base-36 time + counter + random.
- **Click path:** the row is reserved synchronously, then the storage write and the order request start in the same tick.
- **Content script** is bundled as one IIFE file (content scripts cannot import ES modules). Everything else is built as modules.
- **Rate limits:** Delta's quota is 20,000 weight per 5 minutes. Place, edit and cancel cost 5 each. Trailing edits are low priority, one in flight per row, with a 2 second backoff after a failure.

## 14. Spike results (Delta Demo, India testnet)
- **S1 passed.** Delta accepts several reduce-only stop and limit orders whose total size exceeds the position (4 orders of size 1 on a position of 2). The per-row design stands; the section 7 fallback is not needed.
- **S1 finding.** When a row exits, Delta cancels another row's reduce-only **limit** (take-profit) order with `cancellation_reason = no_position_left_for_reduce_only` if the limit orders add up to more than the remaining position. Stop-loss orders (state `pending`) were not affected. The engine now re-places a trimmed take-profit after its own cancels land (`healTakeProfits`).
- **S2 passed.** A market order response already contains `state: closed`, `unfilled_size: 0` and `average_fill_price`. The private `v2/user_trades` fill (field `c` = client order id, `p` price, `s` size) arrives about 150 ms earlier than the HTTP response, so protection starts from the stream fill when it comes first.
- **S3 passed.** `trades` messages: `{p, s, r, sy, t, ts, type}`. `ob_l1`: `{ap, bp, as, bs, lts, sy}`. Private `orders` messages are flat objects with the REST field names plus `action` and `reason`. `positions` messages carry the signed `size` and `product_id`. Real samples are in `tests/fixtures/ws-samples.json`.
- **S4.** Round trip from the test machine to Delta testnet is about 190 ms for a signed GET. A market order took 250 to 500 ms. This is mostly network distance.
- **S5 passed.** `PUT /v2/orders` with `id`, `product_id` and `stop_price` edits a stop order. `DELETE /v2/orders/all` with `cancel_limit_orders`, `cancel_stop_orders` and `cancel_reduce_only_orders` works. Open orders are listed with `product_ids` and `states=open,pending`.
- **Product facts:** BTCUSD on Demo has tick size 0.1, contract value 0.001, default leverage 10, settled in USD.
- **End-to-end run** (`npx vite-node scripts/e2e-demo.ts`): 23 of 23 checks passed against Demo (entry, protection, second row, opposite block, stepper edit, manual trail on the latest row, close first row with the other row keeping SL and TP, close all, reverse, live auto trail).
