/**
 * X 出力アダプタ（docs/01 §8・docs/05・docs/06 M5）。
 * 投稿・削除のみ（読み取りは Phase 2）。スレッドは原子性に注意（部分失敗時は未完マーク＋停止）。
 */
export interface PostOptions {
  /** 冪等キー（同じキーで再試行しても二重投稿しない）。 */
  idempotencyKey?: string;
  /** dryRun=true で実投稿しない（mock 経路）。既定 true。 */
  dryRun?: boolean;
  /** 在 reply chain の場合の上位 tweet ID。 */
  inReplyTo?: string;
}

export interface PostResult {
  id: string;
  url?: string;
  dryRun: boolean;
}

export interface ThreadResult {
  ids: string[];
  /** 部分失敗時に true。第一策は「未完マーク＋アラート＋停止（killswitch連動）」（01 §8-5）。 */
  partial: boolean;
  /** 失敗した index（partial=true 時）。 */
  failedAt?: number;
  /** ベストエフォートで削除された（レート余裕時のみ実行）tweet IDs。 */
  rolledBack?: string[];
}

export interface IXClient {
  post(text: string, opts?: PostOptions): Promise<PostResult>;
  postThread(segments: string[], opts?: PostOptions): Promise<ThreadResult>;
  delete(id: string): Promise<void>;
}
