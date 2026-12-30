# v0.4.2 — Prevent trailing-stop reset on reconciliation

- Fixed a protection lifecycle bug: startup recovery and the one-minute reconciliation previously PUT the same `trail_amount` to Delta repeatedly.
- An unchanged, verified trailing order is now left untouched.
- If only position quantity changes, the update omits `trail_amount` so the exchange can retain the existing trailing reference.
- The trail amount is resent only when the configured distance actually changes.
- This is a source-level fix; it still requires compilation and Demo verification against the Delta account.
