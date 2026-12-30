/** Tick-safe price helpers. Prices are numbers in memory and strings on the wire. */

export function decimalsOf(tick: string | number): number {
  const s = String(tick);
  if (s.includes('e-')) return Number(s.split('e-')[1]);
  const i = s.indexOf('.');
  return i === -1 ? 0 : s.length - i - 1;
}

export type RoundMode = 'nearest' | 'down' | 'up';

export function roundToTick(price: number, tick: string | number, mode: RoundMode = 'nearest'): number {
  const t = Number(tick);
  if (!(t > 0)) throw new Error('Invalid tick size');
  const n = price / t;
  const eps = 1e-9;
  const k = mode === 'down' ? Math.floor(n + eps) : mode === 'up' ? Math.ceil(n - eps) : Math.round(n);
  return Number((k * t).toFixed(decimalsOf(tick)));
}

export function priceString(price: number, tick: string | number): string {
  return price.toFixed(decimalsOf(tick));
}
