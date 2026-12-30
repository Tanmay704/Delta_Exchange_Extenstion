import type { Row } from '@shared/types';

export function pointsFor(side: 'buy' | 'sell', avg: number, price: number): number {
  return side === 'buy' ? price - avg : avg - price;
}

export function rowOpenPoints(row: Row, ltp: number | null): number {
  if (row.avgPrice === undefined || ltp === null) return 0;
  return pointsFor(row.side, row.avgPrice, ltp);
}

export function toUsd(points: number, size: number, contractValue: number): number {
  return points * size * contractValue;
}

/** Money at risk if the stop fires now. Zero when the stop is already at or beyond break-even. */
export function riskToStopUsd(row: Row, contractValue: number): number {
  if (row.avgPrice === undefined || !row.sl) return 0;
  const lossPoints = row.side === 'buy' ? row.avgPrice - row.sl.price : row.sl.price - row.avgPrice;
  return Math.max(0, lossPoints) * row.size * contractValue;
}
