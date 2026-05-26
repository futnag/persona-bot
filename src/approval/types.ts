/**
 * 承認キュー（docs/05 §7・docs/06 M5）。
 * 候補を人間に提示し、approve/reject/kill/timeout のいずれかを返す。
 * インターフェース抽象で実装を差替（Discord webhook+Bot ／ Slack ／ Web UI 等）。
 */
export type ApprovalVerdict = "approve" | "reject" | "kill" | "timeout";

export interface ApprovalRequest {
  personaId: string;
  publicText: string;
  /** 元刺激の要約（embed メタ用）。 */
  stimulus?: string;
  source?: string;
  /** ゲート判定の要約（embed メタ用）。 */
  gateRationale?: string;
  /** 任意のラベル（dryRun/Phase など、embed バッジ）。 */
  labels?: string[];
}

export interface ApprovalResult {
  verdict: ApprovalVerdict;
  /** リアクションを付けたユーザー（Bot は除外）。 */
  reviewer?: string;
  /** メッセージ ID（監査用）。 */
  messageId?: string;
  /** 補足（理由など）。 */
  reason?: string;
}

export interface IApproval {
  request(req: ApprovalRequest): Promise<ApprovalResult>;
}
