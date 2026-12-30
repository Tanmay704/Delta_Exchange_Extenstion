import type { KV } from './exchange';
import type { LogEntry } from '@shared/types';
import { MAX_LOG_ENTRIES, STORAGE } from '@shared/constants';
import { redact } from '../core/redact';

export class TradeLog {
  private entries: LogEntry[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly kv: KV, private readonly now: () => number) {}

  async load(): Promise<void> {
    this.entries = (await this.kv.get<LogEntry[]>(STORAGE.LOG)) ?? [];
  }

  add(kind: string, detail: string, rowId?: string): void {
    this.entries.push({ t: this.now(), kind, detail: redact(detail), rowId });
    if (this.entries.length > MAX_LOG_ENTRIES) this.entries.splice(0, this.entries.length - MAX_LOG_ENTRIES);
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.kv.set(STORAGE.LOG, this.entries).catch(() => undefined);
      }, 500);
    }
  }

  all(): LogEntry[] {
    return this.entries;
  }

  toCsv(): string {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const lines = ['time_iso,kind,row_id,detail'];
    for (const e of this.entries) lines.push([new Date(e.t).toISOString(), e.kind, e.rowId ?? '', esc(e.detail)].join(','));
    return lines.join('\n');
  }
}
