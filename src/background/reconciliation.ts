import type { DeltaPosition, RiskSettings } from '@shared/types';

/**
 * Position reconciliation uses Delta REST snapshots as source of truth.
 * The service worker invokes this on startup, alarm wakeups, fill gaps and position events.
 */
export function hasOpenPosition(position: DeltaPosition | null | undefined): boolean {
  return Boolean(position && Number(position.size) !== 0);
}

export function isAutomationActive(settings: RiskSettings): boolean {
  return settings.autoProtect && !settings.manualOverride;
}
