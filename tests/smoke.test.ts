import { describe, expect, it } from 'vitest';
import { computeProtection } from '@trading/risk';
import { TrailingManager } from '@trading/trailing-manager';
import { isTrailingOrderUnchanged, signedTrailAmount } from '@delta/protection';

describe('risk calculations', () => {
  const product = { id: 27, symbol: 'BTCUSD', tick_size: '0.5' };
  const settings = {
    productSymbol: 'BTCUSD', autoProtect: true, manualOverride: false,
    stopLossDistance: 100, takeProfitDistance: 200, trailingDistance: 25,
    triggerMethod: 'last_traded_price' as const, leverage: 0, defaultQuantity: 0,
  };
  it('computes long protection from Delta average entry', () => {
    expect(computeProtection({ product_id: 27, size: 2, entry_price: '90000' }, settings, product))
      .toEqual({ stopLossPrice: 89900, takeProfitPrice: 90200 });
  });
  it('computes short protection from Delta average entry', () => {
    expect(computeProtection({ product_id: 27, size: -2, entry_price: '90000' }, settings, product))
      .toEqual({ stopLossPrice: 90100, takeProfitPrice: 89800 });
  });
  it('rounds computed levels to instrument tick', () => {
    expect(computeProtection({ product_id: 27, size: 1, entry_price: '90000.2' }, settings, product))
      .toEqual({ stopLossPrice: 89900, takeProfitPrice: 90200 });
  });
});



describe('native trailing amount direction', () => {
  it('uses negative trail amount for a long position protective sell stop', () => {
    expect(signedTrailAmount(2, 100)).toBe('-100');
  });
  it('uses positive trail amount for a short position protective buy stop', () => {
    expect(signedTrailAmount(-2, 100)).toBe('100');
  });
});

describe('trailing stop monotonicity', () => {
  const manager = new TrailingManager();
  const config = { enabled: true, trailDistance: 100, activationOffset: 0 };
  it('never loosens a long stop when price retraces', () => {
    const raised = manager.computeNextStop('buy', 90200, 89900, config);
    expect(raised).toBe(90100);
    expect(manager.computeNextStop('buy', 90100, raised, config)).toBe(90100);
  });
  it('never loosens a short stop when price rebounds', () => {
    const lowered = manager.computeNextStop('sell', 89800, 90100, config);
    expect(lowered).toBe(89900);
    expect(manager.computeNextStop('sell', 89950, lowered, config)).toBe(89900);
  });
});


describe('trailing reconciliation stability', () => {
  it('does not re-submit an unchanged long trailing order', () => {
    expect(isTrailingOrderUnchanged({ size: 2, trail_amount: '-10' }, 2, 10)).toBe(true);
  });
  it('does not re-submit an unchanged short trailing order', () => {
    expect(isTrailingOrderUnchanged({ size: 2, trail_amount: '10' }, -2, 10)).toBe(true);
  });
  it('updates when quantity changes', () => {
    expect(isTrailingOrderUnchanged({ size: 2, trail_amount: '-10' }, 3, 10)).toBe(false);
  });
  it('updates when configured trail distance changes', () => {
    expect(isTrailingOrderUnchanged({ size: 2, trail_amount: '-10' }, 2, 15)).toBe(false);
  });
});
