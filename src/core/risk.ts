import type { Limits } from '@shared/types';

export interface RiskCheckInput {
  limits: Limits;
  openRows: number;
  openRiskUsd: number;
  newRiskUsd: number;
  realizedTodayUsd: number;
  openMtmUsd: number;
}

/** Returns a human-readable reason when an entry must be blocked, otherwise null. */
export function entryBlockedReason(i: RiskCheckInput): string | null {
  const { limits } = i;
  if (limits.dailyMaxLoss > 0 && i.realizedTodayUsd + i.openMtmUsd <= -limits.dailyMaxLoss) {
    return `Daily max loss reached (${limits.dailyMaxLoss} USD).`;
  }
  if (limits.maxOpenRows > 0 && i.openRows >= limits.maxOpenRows) {
    return `Maximum open rows reached (${limits.maxOpenRows}).`;
  }
  if (limits.maxTotalRisk > 0 && i.openRiskUsd + i.newRiskUsd > limits.maxTotalRisk + 1e-9) {
    return `Total risk would exceed the limit (${limits.maxTotalRisk} USD).`;
  }
  return null;
}

export function dayKey(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
