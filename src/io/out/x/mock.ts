import type { IXClient, PostOptions, PostResult, ThreadResult } from "./types.js";

/**
 * モック X クライアント（dry-run／テスト）。実投稿しない。
 * - idempotencyKey で二重投稿防止（同キー再呼出は既存 ID を返す）。
 * - scenario でスレッドの部分失敗等を再現可能。
 */
export interface MockScenario {
  /** thread の k 番目で失敗させる（0 始まり、null で失敗無し）。 */
  failAtIndex?: number;
  /** post() が単発で失敗する。 */
  failPost?: boolean;
  /** delete を許す（true）。レート逼迫時の挙動を模す（false で delete 拒否）。 */
  allowDelete?: boolean;
}

export class MockXClient implements IXClient {
  posted: PostResult[] = [];
  deleted: string[] = [];
  /** idempotencyKey -> postId */
  private byKey = new Map<string, string>();
  private seq = 1;

  constructor(public scenario: MockScenario = { allowDelete: true }) {}

  async post(text: string, opts: PostOptions = {}): Promise<PostResult> {
    if (opts.idempotencyKey && this.byKey.has(opts.idempotencyKey)) {
      const id = this.byKey.get(opts.idempotencyKey)!;
      return { id, dryRun: opts.dryRun !== false };
    }
    if (this.scenario.failPost) throw new Error("mock post failed");
    const id = `mock_${this.seq++}`;
    if (opts.idempotencyKey) this.byKey.set(opts.idempotencyKey, id);
    const r: PostResult = { id, dryRun: opts.dryRun !== false };
    this.posted.push({ ...r, ...(text ? { url: `mock://x/${id}` } : {}) });
    return r;
  }

  async postThread(segments: string[], opts: PostOptions = {}): Promise<ThreadResult> {
    const ids: string[] = [];
    let prev = opts.inReplyTo;
    for (let i = 0; i < segments.length; i++) {
      try {
        if (this.scenario.failAtIndex === i) throw new Error(`mock thread fail at ${i}`);
        const key = opts.idempotencyKey ? `${opts.idempotencyKey}#${i}` : undefined;
        const postOpts: PostOptions = { dryRun: opts.dryRun ?? true };
        if (key) postOpts.idempotencyKey = key;
        if (prev) postOpts.inReplyTo = prev;
        const r = await this.post(segments[i]!, postOpts);
        ids.push(r.id);
        prev = r.id;
      } catch {
        // 部分失敗：第一策は未完マーク＋停止。delete はベストエフォートで試みる（許可されている場合）。
        const rolledBack: string[] = [];
        if (this.scenario.allowDelete) {
          for (const id of ids) {
            try {
              await this.delete(id);
              rolledBack.push(id);
            } catch {
              /* レート逼迫を想定 */
            }
          }
        }
        const out: ThreadResult = { ids, partial: true, failedAt: i };
        if (rolledBack.length > 0) out.rolledBack = rolledBack;
        return out;
      }
    }
    return { ids, partial: false };
  }

  async delete(id: string): Promise<void> {
    if (this.scenario.allowDelete === false) throw new Error("rate-limited: cannot delete");
    this.deleted.push(id);
  }
}
