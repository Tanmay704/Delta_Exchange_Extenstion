export interface TrailingConfig {
  enabled: boolean;
  trailDistance: number;
  activationOffset: number;
}

export class TrailingManager {
  computeNextStop(
    side: 'buy' | 'sell',
    currentPrice: number,
    currentStop: number,
    config: TrailingConfig
  ): number {
    if (!config.enabled) {
      return currentStop;
    }

    if (side === 'buy') {
      const candidate = currentPrice - config.trailDistance;
      return Math.max(currentStop, candidate);
    }

    const candidate = currentPrice + config.trailDistance;
    return Math.min(currentStop, candidate);
  }
}
