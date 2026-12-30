/** Pair shown on a Delta trading page, from the URL path. Example: /app/futures/trade/BTC/BTCUSD gives BTCUSD. */
export function detectSymbol(pathname: string): string | null {
  const parts = pathname.split('/').filter(Boolean);
  const i = parts.findIndex((p) => p.toLowerCase() === 'trade');
  if (i === -1 || i === parts.length - 1) return null;
  const last = decodeURIComponent(parts[parts.length - 1]);
  return /^[A-Za-z0-9_.:-]{2,40}$/.test(last) ? last : null;
}
