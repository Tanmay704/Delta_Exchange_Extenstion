import type { DeltaPosition, DeltaProduct, RiskSettings } from '@shared/types';

export interface ComputedProtection {
  stopLossPrice?: number;
  takeProfitPrice?: number;
}

export function computeProtection(
  position: DeltaPosition,
  settings: RiskSettings,
  product: DeltaProduct,
): ComputedProtection {
  const entry = Number(position.entry_price);
  const tick = Number(product.tick_size);
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(tick) || tick <= 0) {
    throw new Error('Delta returned an invalid entry price or tick size.');
  }
  const long = Number(position.size) > 0;
  const round = (n: number) => Math.round(n / tick) * tick;
  return {
    ...(settings.stopLossDistance > 0
      ? { stopLossPrice: round(entry + (long ? -1 : 1) * settings.stopLossDistance) }
      : {}),
    ...(settings.takeProfitDistance > 0
      ? { takeProfitPrice: round(entry + (long ? 1 : -1) * settings.takeProfitDistance) }
      : {}),
  };
}
