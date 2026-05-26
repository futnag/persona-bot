import { describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryAuditLog, MirroringAuditLog, SqliteAuditLog, shouldMirror, type IDiscordNotifier } from "./index.js";

function tmpDb(): string {
  return join(mkdtempSync(join(tmpdir(), "audit-")), "audit.db");
}

describe("SqliteAuditLog", () => {
  it("append → tail で新しい順に取得", async () => {
    const log = new SqliteAuditLog(tmpDb());
    await log.append({ personaId: "soseki", phase: "generation", summary: "g1" });
    await log.append({ personaId: "soseki", phase: "gate", verdict: "allow", summary: "ok" });
    await log.append({ personaId: "soseki", phase: "post", verdict: "ok", postId: "id123", summary: "posted" });
    const rows = await log.tail(10);
    expect(rows.map((r) => r.phase)).toEqual(["post", "gate", "generation"]);
    expect(rows[0]?.postId).toBe("id123");
    await log.close();
  });
});

describe("shouldMirror", () => {
  const base = { personaId: "soseki", summary: "x" };
  it("killswitch / gate block / approval reject|kill|timeout / post fail は常にミラー", () => {
    expect(shouldMirror({ ...base, phase: "killswitch", verdict: "on" })).toBe(true);
    expect(shouldMirror({ ...base, phase: "gate", verdict: "block" })).toBe(true);
    expect(shouldMirror({ ...base, phase: "approval", verdict: "reject" })).toBe(true);
    expect(shouldMirror({ ...base, phase: "approval", verdict: "kill" })).toBe(true);
    expect(shouldMirror({ ...base, phase: "approval", verdict: "timeout" })).toBe(true);
    expect(shouldMirror({ ...base, phase: "post", verdict: "fail" })).toBe(true);
    expect(shouldMirror({ ...base, phase: "error" })).toBe(true);
  });
  it("post success は mirror_success フラグで切替", () => {
    expect(shouldMirror({ ...base, phase: "post", verdict: "ok" })).toBe(true);
    expect(shouldMirror({ ...base, phase: "post", verdict: "ok" }, { mirrorSuccess: false })).toBe(false);
  });
});

describe("MirroringAuditLog", () => {
  it("条件に合うイベントだけ notifier に渡し、外れたら静かに通る", async () => {
    const send = vi.fn(async () => {});
    const notifier: IDiscordNotifier = { send };
    const base = new InMemoryAuditLog();
    const log = new MirroringAuditLog(base, notifier, { mirrorSuccess: false });
    await log.append({ personaId: "soseki", phase: "generation", summary: "g" }); // 静か
    await log.append({ personaId: "soseki", phase: "gate", verdict: "block", summary: "bad" }); // ミラー
    await log.append({ personaId: "soseki", phase: "post", verdict: "ok", postId: "x", summary: "ok" }); // 既定 false
    expect(send).toHaveBeenCalledTimes(1);
  });
});
