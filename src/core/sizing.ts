import type { Preset } from '@shared/types';

export type SizeResult =
  | { ok: true; contracts: number; estimatedRiskUsd: number }
  | { ok: false; reason: string; minRiskUsd?: number };

/** Contracts so that a stop-out at `sl` points loses at most `riskAmount` (estimate). */
export function computeContracts(preset: Preset, contractValue: number): SizeResult {
  if (!(preset.sl > 0)) return { ok: false, reason: 'Stop-loss distance must be greater than 0.' };
  if (!(contractValue > 0)) return { ok: false, reason: 'Contract value is unknown for this product.' };
  const riskPerContract = preset.sl * contractValue;
  if (preset.qtyMode === 'fixed') {
    const q = Math.floor(preset.fixedQty);
    if (q < 1) return { ok: false, reason: 'Fixed quantity must be at least 1 contract.' };
    return capped(q, preset, riskPerContract);
  }
  if (!(preset.riskAmount > 0)) return { ok: false, reason: 'Risk amount must be greater than 0.' };
  const raw = Math.floor(preset.riskAmount / riskPerContract + 1e-9);
  if (raw < 1) {
    return {
      ok: false,
      reason: `Risk too small for 1 contract. Minimum risk is ${riskPerContract.toFixed(4)} USD at SL ${preset.sl}.`,
      minRiskUsd: riskPerContract,
    };
  }
  return capped(raw, preset, riskPerContract);
}

function capped(q: number, preset: Preset, riskPerContract: number): SizeResult {
  const max = preset.maxQtyPerEntry > 0 ? Math.floor(preset.maxQtyPerEntry) : q;
  const contracts = Math.min(q, max);
  return { ok: true, contracts, estimatedRiskUsd: contracts * riskPerContract };
}
