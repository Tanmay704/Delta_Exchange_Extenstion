import type { TradeRecord } from '@shared/types';

export class TradeLedger {
  private records: TradeRecord[] = [];

  add(record: TradeRecord): void {
    this.records.push(record);
  }

  list(): TradeRecord[] {
    return [...this.records];
  }
}
