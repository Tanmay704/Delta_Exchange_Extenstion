import type { GlobalSettings } from '@shared/types';

export function fromUsd(usd: number, s: Pick<GlobalSettings, 'currency' | 'usdInr'>): number {
  return s.currency === 'INR' ? usd * s.usdInr : usd;
}

export function toUsdAmount(value: number, s: Pick<GlobalSettings, 'currency' | 'usdInr'>): number {
  return s.currency === 'INR' ? value / s.usdInr : value;
}

export function formatMoney(usd: number, s: Pick<GlobalSettings, 'currency' | 'usdInr'>): string {
  const v = fromUsd(usd, s);
  const sign = v < 0 ? '-' : '';
  const sym = s.currency === 'INR' ? '₹' : '$';
  return `${sign}${sym}${Math.abs(v).toFixed(2)}`;
}
