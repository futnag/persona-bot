/**
 * 監査ログ（docs/05 §7・docs/06 M5）。全イベントを永続化＋Discord ミラー（block/kill/post失敗/成功）。
 * インターフェース抽象で C 昇格時に RDS PostgreSQL 等へ差替可能。
 */
export type AuditPhase =
  | "generation"
  | "gate"
  | "approval"
  | "killswitch"
  | "post"
  | "delete"
  | "error";

export interface AuditEvent {
  /** ISO8601 UTC。append 時に自動付与（明示指定で上書き可）。 */
  timestamp?: string;
  personaId: string;
  phase: AuditPhase;
  /** 簡潔な要約（人が読める一行）。 */
  summary: string;
  /** allow/block/needs_edit/approve/reject/kill/timeout/ok/fail 等。 */
  verdict?: string;
  /** X 投稿の tweet ID（あれば）。 */
  postId?: string;
  /** 任意の追加情報（JSON 化可能）。 */
  extra?: Record<string, unknown>;
}

export interface IAuditLog {
  append(event: AuditEvent): Promise<void>;
  /** 直近 N 件（新しい順）。 */
  tail(n: number): Promise<AuditEvent[]>;
  /** 解放（DB ハンドルクローズ等）。 */
  close(): Promise<void>;
}
