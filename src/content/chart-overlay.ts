/**
 * Chart line drawing is deliberately not faked here. Delta's chart DOM/canvas coordinate
 * system is not a stable public API. The Delta Scalper dock provides exact-price controls;
 * a chart-specific drag adapter must be validated against the live Delta chart before it
 * can safely translate pointer Y coordinates into exchange prices.
 */
console.info('[DeltaScalper] Position controls are injected by delta-integration.js');
