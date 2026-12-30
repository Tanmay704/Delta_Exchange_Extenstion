import type { Side } from '@shared/types';
import { roundToTick } from './decimal';

export interface TrailInput {
  side: Side;
  avg: number;
  ltp: number;
  trail: number;
  currentSl: number;
  tick: string;
}

/**
 * TradingToolX-style auto trail.
 * Nothing moves until profit >= trail. After that SL = LTP -/+ trail.
 * The SL only moves in the profitable direction, by at least one tick.
 * Returns the new SL price, or null when nothing should change.
 */
export function autoTrailTarget(i: TrailInput): number | null {
  if (!(i.trail > 0)) return null;
  const profit = i.side === 'buy' ? i.ltp - i.avg : i.avg - i.ltp;
  if (profit + 1e-9 < i.trail) return null;
  return improve(i, i.side === 'buy' ? i.ltp - i.trail : i.ltp + i.trail);
}

/** Manual trail: SL = LTP -/+ mtrail, only if better than the current SL. */
export function manualTrailTarget(i: Omit<TrailInput, 'trail'> & { mtrail: number }): number | null {
  if (!(i.mtrail > 0)) return null;
  return improve({ ...i, trail: i.mtrail }, i.side === 'buy' ? i.ltp - i.mtrail : i.ltp + i.mtrail);
}

function improve(i: TrailInput, raw: number): number | null {
  const tick = Number(i.tick);
  // Round away from price so the stop is never tighter than requested.
  const target = roundToTick(raw, i.tick, i.side === 'buy' ? 'down' : 'up');
  const better = i.side === 'buy' ? target >= i.currentSl + tick - 1e-9 : target <= i.currentSl - tick + 1e-9;
  if (!better) return null;
  // Stop must stay on the loss side of the market.
  if (i.side === 'buy' ? target >= i.ltp : target <= i.ltp) return null;
  return target;
}
