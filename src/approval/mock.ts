import type { ApprovalRequest, ApprovalResult, ApprovalVerdict, IApproval } from "./types.js";

/**
 * テスト用モック承認。固定 verdict（または順序）を返す。
 * - 関数を渡せば動的に決定可能（Bot 自己リアクションのみで未承認 ⇒ timeout を返す等のシナリオ）。
 */
export class MockApproval implements IApproval {
  private idx = 0;
  constructor(
    private readonly verdicts: ApprovalVerdict[] | ((req: ApprovalRequest, idx: number) => ApprovalResult),
  ) {}
  async request(req: ApprovalRequest): Promise<ApprovalResult> {
    if (typeof this.verdicts === "function") {
      return this.verdicts(req, this.idx++);
    }
    const v = this.verdicts[Math.min(this.idx++, this.verdicts.length - 1)] ?? "approve";
    return { verdict: v, reviewer: "mock", messageId: `mock-${this.idx}` };
  }
}
