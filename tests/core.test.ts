import { describe, expect, it } from 'vitest';
import { decimalsOf, priceString, roundToTick } from '../src/core/decimal';
import { computeContracts } from '../src/core/sizing';
import { autoTrailTarget, manualTrailTarget } from '../src/core/trail';
import { protectionLevels, slIsValid, tpIsValid } from '../src/core/levels';
import { entryBlockedReason } from '../src/core/risk';
import { formatMoney, fromUsd, toUsdAmount } from '../src/core/money';
import { redact } from '../src/core/redact';
import type { Preset } from '../src/shared/types';

const preset = (o: Partial<Preset> = {}): Preset => ({
  symbol: 'BTCUSD', riskAmount: 10, qtyMode: 'risk', fixedQty: 1, maxQtyPerEntry: 1000, sl: 100, tp: 200, trail: 100, mtrail: 50, leverage: 0, ...o,
});

describe('decimal', () => {
  it('counts tick decimals', () => { expect(decimalsOf('0.5')).toBe(1); expect(decimalsOf('1')).toBe(0); expect(decimalsOf('0.0001')).toBe(4); });
  it('rounds to tick in each mode', () => {
    expect(roundToTick(100.74, '0.5')).toBe(100.5);
    expect(roundToTick(100.74, '0.5', 'down')).toBe(100.5);
    expect(roundToTick(100.76, '0.5', 'up')).toBe(101);
    expect(roundToTick(0.3, '0.1', 'down')).toBe(0.3); // float safety
  });
  it('formats price strings', () => { expect(priceString(100, '0.5')).toBe('100.0'); });
});

describe('sizing', () => {
  it('floors contracts so risk is never exceeded', () => {
    const r = computeContracts(preset({ riskAmount: 10, sl: 100 }), 0.001); // 0.1 USD per contract
    expect(r).toEqual({ ok: true, contracts: 100, estimatedRiskUsd: 10 });
  });
  it('rejects when risk is below one contract and reports the minimum', () => {
    const r = computeContracts(preset({ riskAmount: 0.05, sl: 100 }), 0.001);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.minRiskUsd).toBeCloseTo(0.1);
  });
  it('caps by max quantity', () => {
    const r = computeContracts(preset({ riskAmount: 1000, maxQtyPerEntry: 7 }), 0.001);
    expect(r.ok && r.contracts).toBe(7);
  });
  it('supports fixed quantity and rejects zero SL', () => {
    expect(computeContracts(preset({ qtyMode: 'fixed', fixedQty: 3 }), 0.001)).toMatchObject({ ok: true, contracts: 3 });
    expect(computeContracts(preset({ sl: 0 }), 0.001).ok).toBe(false);
  });
  it('does not lose a contract to float error', () => {
    expect(computeContracts(preset({ riskAmount: 0.3, sl: 1 }), 0.1)).toMatchObject({ ok: true, contracts: 3 });
  });
});

describe('auto trail (TradingToolX example: buy at 100, SL 96, trail 5)', () => {
  const base = { side: 'buy' as const, avg: 100, trail: 5, tick: '1' };
  it('does nothing at 99 and 104', () => {
    expect(autoTrailTarget({ ...base, ltp: 99, currentSl: 96 })).toBeNull();
    expect(autoTrailTarget({ ...base, ltp: 104, currentSl: 96 })).toBeNull();
  });
  it('moves SL to 100 at 105 and to 101 at 106', () => {
    expect(autoTrailTarget({ ...base, ltp: 105, currentSl: 96 })).toBe(100);
    expect(autoTrailTarget({ ...base, ltp: 106, currentSl: 100 })).toBe(101);
  });
  it('does nothing when price falls back to 105', () => {
    expect(autoTrailTarget({ ...base, ltp: 105, currentSl: 101 })).toBeNull();
  });
  it('never loosens the stop', () => {
    expect(autoTrailTarget({ ...base, ltp: 110, currentSl: 106 })).toBeNull();
  });
  it('mirrors for shorts', () => {
    const s = { side: 'sell' as const, avg: 100, trail: 5, tick: '1' };
    expect(autoTrailTarget({ ...s, ltp: 96, currentSl: 104 })).toBeNull();
    expect(autoTrailTarget({ ...s, ltp: 95, currentSl: 104 })).toBe(100);
    expect(autoTrailTarget({ ...s, ltp: 94, currentSl: 100 })).toBe(99);
  });
  it('respects tick size and moves by at least one tick', () => {
    expect(autoTrailTarget({ side: 'buy', avg: 100, ltp: 105.3, trail: 5, currentSl: 100, tick: '0.5' })).toBeNull(); // 100.3 -> 100.0, no gain
    expect(autoTrailTarget({ side: 'buy', avg: 100, ltp: 105.6, trail: 5, currentSl: 100, tick: '0.5' })).toBe(100.5);
  });
  it('is off when trail is 0', () => {
    expect(autoTrailTarget({ ...base, trail: 0, ltp: 200, currentSl: 96 })).toBeNull();
  });
});

describe('manual trail (SL = LTP - mtrail)', () => {
  const base = { side: 'buy' as const, avg: 100, mtrail: 2, tick: '1' };
  it('matches the examples', () => {
    expect(manualTrailTarget({ ...base, ltp: 99, currentSl: 96 })).toBe(97);
    expect(manualTrailTarget({ ...base, ltp: 104, currentSl: 97 })).toBe(102);
  });
  it('does not loosen', () => { expect(manualTrailTarget({ ...base, ltp: 104, currentSl: 103 })).toBeNull(); });
  it('works for shorts', () => { expect(manualTrailTarget({ side: 'sell', avg: 100, mtrail: 2, tick: '1', ltp: 96, currentSl: 104 })).toBe(98); });
});

describe('levels', () => {
  it('computes SL and TP from the row average', () => {
    expect(protectionLevels('buy', 90000.2, 100, 200, '0.5')).toEqual({ slPrice: 89900, tpPrice: 90200.5 });
    expect(protectionLevels('sell', 90000, 100, 0, '0.5')).toEqual({ slPrice: 90100, tpPrice: undefined });
  });
  it('validates sides', () => {
    expect(slIsValid('buy', 99, 100)).toBe(true);
    expect(slIsValid('buy', 101, 100)).toBe(false);
    expect(tpIsValid('sell', 99, 100)).toBe(true);
  });
});

describe('risk limits', () => {
  const base = { limits: { dailyMaxLoss: 50, maxTotalRisk: 100, maxOpenRows: 3 }, openRows: 0, openRiskUsd: 0, newRiskUsd: 10, realizedTodayUsd: 0, openMtmUsd: 0 };
  it('allows a normal entry', () => { expect(entryBlockedReason(base)).toBeNull(); });
  it('blocks at daily max loss including open loss', () => { expect(entryBlockedReason({ ...base, realizedTodayUsd: -30, openMtmUsd: -20 })).toMatch(/Daily max loss/); });
  it('blocks at max rows and max total risk', () => {
    expect(entryBlockedReason({ ...base, openRows: 3 })).toMatch(/open rows/);
    expect(entryBlockedReason({ ...base, openRiskUsd: 95 })).toMatch(/Total risk/);
  });
  it('treats 0 as off', () => { expect(entryBlockedReason({ ...base, limits: { dailyMaxLoss: 0, maxTotalRisk: 0, maxOpenRows: 0 }, realizedTodayUsd: -1e6 })).toBeNull(); });
});

describe('money', () => {
  it('converts for display only', () => {
    const s = { currency: 'INR' as const, usdInr: 85 };
    expect(fromUsd(2, s)).toBe(170);
    expect(toUsdAmount(170, s)).toBe(2);
    expect(formatMoney(-1, s)).toBe('-₹85.00');
    expect(formatMoney(1.5, { currency: 'USD', usdInr: 85 })).toBe('$1.50');
  });
});

describe('redact', () => {
  it('hides secrets, signatures and credential fields', () => {
    expect(redact('key=ABCDEF123456 failed', ['ABCDEF123456'])).toBe('key=[redacted] failed');
    expect(redact('{"api_secret":"hunter2hunter2"}')).not.toContain('hunter2');
    expect(redact('sig ' + 'a'.repeat(64))).toBe('sig [redacted-sig]');
  });
});
