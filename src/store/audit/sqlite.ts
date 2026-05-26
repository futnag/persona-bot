import Database from "better-sqlite3";
import { resolve } from "node:path";
import type { AuditEvent, IAuditLog } from "./types.js";

/**
 * ローカル監査ログ（SQLite・同期）。Windows 含むプリビルト有。
 * AWS 昇格時は RDS PostgreSQL 実装へ差替（同一インターフェース）。
 */
export class SqliteAuditLog implements IAuditLog {
  private readonly db: Database.Database;
  constructor(pathOverride?: string) {
    const path = resolve(process.cwd(), pathOverride ?? process.env.AUDIT_DB_PATH ?? "audit.db");
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        persona_id TEXT NOT NULL,
        phase TEXT NOT NULL,
        summary TEXT NOT NULL,
        verdict TEXT,
        post_id TEXT,
        extra TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(timestamp DESC);
    `);
  }

  async append(event: AuditEvent): Promise<void> {
    const stmt = this.db.prepare(
      `INSERT INTO audit_log(timestamp, persona_id, phase, summary, verdict, post_id, extra)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    stmt.run(
      event.timestamp ?? new Date().toISOString(),
      event.personaId,
      event.phase,
      event.summary,
      event.verdict ?? null,
      event.postId ?? null,
      event.extra ? JSON.stringify(event.extra) : null,
    );
  }

  async tail(n: number): Promise<AuditEvent[]> {
    const rows = this.db
      .prepare(
        `SELECT timestamp, persona_id, phase, summary, verdict, post_id, extra
         FROM audit_log ORDER BY id DESC LIMIT ?`,
      )
      .all(n) as Array<{
      timestamp: string;
      persona_id: string;
      phase: string;
      summary: string;
      verdict: string | null;
      post_id: string | null;
      extra: string | null;
    }>;
    return rows.map((r) => ({
      timestamp: r.timestamp,
      personaId: r.persona_id,
      phase: r.phase as AuditEvent["phase"],
      summary: r.summary,
      ...(r.verdict ? { verdict: r.verdict } : {}),
      ...(r.post_id ? { postId: r.post_id } : {}),
      ...(r.extra ? { extra: JSON.parse(r.extra) } : {}),
    }));
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
