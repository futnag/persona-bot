import type { AuditEvent, IAuditLog } from "./types.js";
import { SqliteAuditLog } from "./sqlite.js";
import { MirroringAuditLog, type IDiscordNotifier } from "./mirror.js";

export type { AuditEvent, AuditPhase, IAuditLog } from "./types.js";
export { SqliteAuditLog } from "./sqlite.js";
export { MirroringAuditLog, type IDiscordNotifier, type MirrorOptions, shouldMirror } from "./mirror.js";

/** ローカル既定。AWS 昇格時は RDS 実装へ差し替え（同一インターフェース）。 */
export function createAuditLog(opts?: {
  pathOverride?: string;
  notifier?: IDiscordNotifier;
  mirrorSuccess?: boolean;
}): IAuditLog {
  const base = new SqliteAuditLog(opts?.pathOverride);
  if (!opts?.notifier) return base;
  return new MirroringAuditLog(base, opts.notifier, { mirrorSuccess: opts.mirrorSuccess ?? true });
}

/** テスト用：インメモリ監査ログ。 */
export class InMemoryAuditLog implements IAuditLog {
  events: AuditEvent[] = [];
  async append(event: AuditEvent): Promise<void> {
    this.events.push({ timestamp: new Date().toISOString(), ...event });
  }
  async tail(n: number): Promise<AuditEvent[]> {
    return [...this.events].reverse().slice(0, n);
  }
  async close(): Promise<void> {
    /* noop */
  }
}
