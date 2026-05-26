import { describe, expect, it } from "vitest";
import { MockApproval } from "./mock.js";
import type { ApprovalRequest } from "./types.js";

const req: ApprovalRequest = { personaId: "soseki", publicText: "（候補）" };

describe("MockApproval", () => {
  it("verdicts 配列の順序で返す", async () => {
    const m = new MockApproval(["approve", "reject", "kill", "timeout"]);
    expect((await m.request(req)).verdict).toBe("approve");
    expect((await m.request(req)).verdict).toBe("reject");
    expect((await m.request(req)).verdict).toBe("kill");
    expect((await m.request(req)).verdict).toBe("timeout");
    // 末尾を超えても末尾を返す（無限）
    expect((await m.request(req)).verdict).toBe("timeout");
  });

  it("関数モードで「Bot 初期リアクションのみ＝未承認（timeout）」を再現する", async () => {
    // Bot 自身しかリアクションを付けていない（＝他ユーザー反応なし）状況をシミュレート。
    // ポーリングが timeout を返すべきケース。
    const m = new MockApproval((_req, _idx) => ({ verdict: "timeout", reason: "only-bot-reactions" }));
    const r = await m.request(req);
    expect(r.verdict).toBe("timeout");
    expect(r.reason).toBe("only-bot-reactions");
  });
});
