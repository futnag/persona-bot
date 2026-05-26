import type { AuditEvent, IAuditLog } from "./types.js";

/**
 * 監査ミラー：特定の重要イベント（block/killswitch/post 失敗・成功）を Discord 等へ通知。
 * Discord 送信関数は依存注入（テスト容易性のため）。失敗は黙って吸収（監査は止めない）。
 */
export interface IDiscordNotifier {
  send(text: string): Promise<void>;
}

export interface MirrorOptions {
  /** 成功投稿もミラーするか（既定 true、C 昇格時に false 可）。 */
  mirrorSuccess?: boolean;
}

/** ミラー対象判定：blocked/killswitch/post失敗/（任意で）成功投稿。 */
export function shouldMirror(event: AuditEvent, opts: MirrorOptions = {}): boolean {
  const v = (event.verdict ?? "").toLowerCase();
  if (event.phase === "killswitch") return true;
  if (event.phase === "gate" && (v === "block" || v === "needs_edit")) return true;
  if (event.phase === "approval" && (v === "reject" || v === "kill" || v === "timeout")) return true;
  if (event.phase === "post" && v === "fail") return true;
  if (event.phase === "error") return true;
  if (event.phase === "post" && v === "ok" && (opts.mirrorSuccess ?? true)) return true;
  return false;
}

/** ベース実装をラップし、append 時にミラー条件を満たせば notifier を呼ぶ。 */
export class MirroringAuditLog implements IAuditLog {
  constructor(
    private readonly base: IAuditLog,
    private readonly notifier: IDiscordNotifier,
    private readonly opts: MirrorOptions = {},
  ) {}
  async append(event: AuditEvent): Promise<void> {
    await this.base.append(event);
    if (shouldMirror(event, this.opts)) {
      try {
        await this.notifier.send(formatLine(event));
      } catch {
        /* 監査は止めない */
      }
    }
  }
  tail(n: number) {
    return this.base.tail(n);
  }
  close() {
    return this.base.close();
  }
}

function formatLine(e: AuditEvent): string {
  const ts = e.timestamp ?? new Date().toISOString();
  const head = `[${ts}] ${e.personaId} / ${e.phase}${e.verdict ? `=${e.verdict}` : ""}`;
  const post = e.postId ? ` post=${e.postId}` : "";
  return `${head}${post}\n${e.summary}`;
}
