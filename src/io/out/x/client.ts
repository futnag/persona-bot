import { TwitterApi } from "twitter-api-v2";
import type { XConfig } from "../../../config/loadConfig.js";
import type { IXClient, PostOptions, PostResult, ThreadResult } from "./types.js";

/**
 * X クライアント（OAuth 1.0a User Context・twitter-api-v2 経由）。
 * - スレッドは sequential post + in_reply_to_tweet_id でチェーン化。
 * - 部分失敗の第一策は「未完マーク＋停止」（ThreadResult.partial=true・failedAt）。
 *   delete はベストエフォート（レート逼迫時は失敗を黙って無視）。
 * - idempotencyKey はインメモリで二重投稿を防ぐ（同一プロセス内の retry 対策）。
 */
export class XClient implements IXClient {
  private readonly client: TwitterApi;
  private readonly byKey = new Map<string, string>();
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;

  constructor(cfg: XConfig) {
    const appKey = process.env[cfg.oauth.consumer_key_env];
    const appSecret = process.env[cfg.oauth.consumer_secret_env];
    const accessToken = process.env[cfg.oauth.access_token_env];
    const accessSecret = process.env[cfg.oauth.access_secret_env];
    if (!appKey || !appSecret || !accessToken || !accessSecret) {
      throw new Error(
        `X OAuth env 未設定: ${cfg.oauth.consumer_key_env}/${cfg.oauth.consumer_secret_env}/${cfg.oauth.access_token_env}/${cfg.oauth.access_secret_env}`,
      );
    }
    this.client = new TwitterApi({ appKey, appSecret, accessToken, accessSecret });
    this.maxAttempts = cfg.retry.max_attempts;
    this.baseBackoffMs = cfg.retry.base_backoff_ms;
  }

  private static isRetryable(err: unknown): boolean {
    const status = (err as { code?: number; status?: number })?.status ?? (err as { code?: number })?.code;
    if (typeof status === "number") return status === 429 || status >= 500;
    return true; // ネットワーク・タイムアウト系
  }
  private sleep(ms: number) {
    return new Promise<void>((r) => setTimeout(r, ms));
  }

  async post(text: string, opts: PostOptions = {}): Promise<PostResult> {
    if (opts.idempotencyKey && this.byKey.has(opts.idempotencyKey)) {
      return { id: this.byKey.get(opts.idempotencyKey)!, dryRun: false };
    }
    const payload: { text: string; reply?: { in_reply_to_tweet_id: string } } = { text };
    if (opts.inReplyTo) payload.reply = { in_reply_to_tweet_id: opts.inReplyTo };

    let lastErr: unknown;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        const r = await this.client.v2.tweet(payload);
        const id = r.data.id;
        if (opts.idempotencyKey) this.byKey.set(opts.idempotencyKey, id);
        return { id, url: `https://x.com/i/web/status/${id}`, dryRun: false };
      } catch (err) {
        lastErr = err;
        if (attempt < this.maxAttempts && XClient.isRetryable(err)) {
          await this.sleep(this.baseBackoffMs * 2 ** (attempt - 1));
          continue;
        }
        break;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("X post failed");
  }

  async postThread(segments: string[], opts: PostOptions = {}): Promise<ThreadResult> {
    const ids: string[] = [];
    let prev = opts.inReplyTo;
    for (let i = 0; i < segments.length; i++) {
      try {
        const postOpts: PostOptions = {};
        if (opts.idempotencyKey) postOpts.idempotencyKey = `${opts.idempotencyKey}#${i}`;
        if (prev) postOpts.inReplyTo = prev;
        const r = await this.post(segments[i]!, postOpts);
        ids.push(r.id);
        prev = r.id;
      } catch {
        // 部分失敗：第一策＝未完マーク＋停止。delete はレート余裕時のみベストエフォート（失敗は無視）。
        const rolledBack: string[] = [];
        for (const id of ids) {
          try {
            await this.delete(id);
            rolledBack.push(id);
          } catch {
            /* レート逼迫想定 */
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
    await this.client.v2.deleteTweet(id);
  }
}
