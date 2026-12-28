import type { Position } from '@shared/types';

export class PositionManager {
  private positions = new Map<number, Position>();

  upsert(position: Position): void {
    this.positions.set(position.productId, position);
  }

  get(productId: number): Position | undefined {
    return this.positions.get(productId);
  }

  getAll(): Position[] {
    return Array.from(this.positions.values());
  }

  clear(): void {
    this.positions.clear();
  }
}
