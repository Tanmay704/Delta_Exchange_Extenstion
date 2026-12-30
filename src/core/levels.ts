import type { Side } from '@shared/types';
import { roundToTick } from './decimal';

/** Initial protection levels from one row's own average fill price. */
export function protectionLevels(side: Side, avg: number, sl: number, tp: number, tick: string) {
  const dir = side === 'buy' ? 1 : -1;
  const slPrice = roundToTick(avg - dir * sl, tick, side === 'buy' ? 'down' : 'up');
  const tpPrice = tp > 0 ? roundToTick(avg + dir * tp, tick, side === 'buy' ? 'up' : 'down') : undefined;
  return { slPrice, tpPrice };
}

export function exitSide(side: Side): Side {
  return side === 'buy' ? 'sell' : 'buy';
}

/** Whether a new SL price is on the loss side of the market. */
export function slIsValid(side: Side, slPrice: number, ltp: number): boolean {
  return side === 'buy' ? slPrice < ltp : slPrice > ltp;
}

export function tpIsValid(side: Side, tpPrice: number, ltp: number): boolean {
  return side === 'buy' ? tpPrice > ltp : tpPrice < ltp;
}
