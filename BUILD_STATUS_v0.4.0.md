# Build status — v0.4.0

- Source TypeScript check: passed using the globally available TypeScript compiler and a temporary Chrome API ambient stub (noImplicitAny disabled for the stubbed environment).
- Full `npm run build`: not verified because `npm ci --ignore-scripts --no-audit --no-fund` timed out in the build environment.
- `npm test`: not run because project dependencies were not installed.
- Delta Demo REST/WebSocket/order lifecycle: not tested in this environment.
- ZIP integrity: checked after archive creation.

Build locally with `npm ci`, `npm run build`, then load the generated `dist` folder in Chrome. Test with Demo funds only and verify all exchange orders on Delta before trading.
