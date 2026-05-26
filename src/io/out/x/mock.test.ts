import { describe, expect, it } from "vitest";
import { MockXClient } from "./mock.js";

describe("MockXClient.post", () => {
  it("idempotencyKey で二重投稿しない", async () => {
    const x = new MockXClient();
    const a = await x.post("hello", { idempotencyKey: "k1" });
    const b = await x.post("hello", { idempotencyKey: "k1" });
    expect(b.id).toBe(a.id);
    expect(x.posted.length).toBe(1);
  });

  it("dryRun フラグを返す", async () => {
    const x = new MockXClient();
    const r = await x.post("x", { dryRun: true });
    expect(r.dryRun).toBe(true);
  });
});

describe("MockXClient.postThread（原子性／部分失敗）", () => {
  it("途中失敗で partial=true、failedAt、ベストエフォート rollback", async () => {
    const x = new MockXClient({ failAtIndex: 1, allowDelete: true });
    const r = await x.postThread(["a", "b", "c"], { idempotencyKey: "thr1" });
    expect(r.partial).toBe(true);
    expect(r.failedAt).toBe(1);
    expect(r.ids.length).toBe(1); // a だけ成功
    expect(r.rolledBack?.length).toBe(1); // 成功したものを削除（ベストエフォート）
    expect(x.deleted).toEqual(r.ids);
  });

  it("レート逼迫で delete 不可（rolledBack なし）", async () => {
    const x = new MockXClient({ failAtIndex: 1, allowDelete: false });
    const r = await x.postThread(["a", "b", "c"]);
    expect(r.partial).toBe(true);
    expect(r.rolledBack ?? []).toEqual([]);
  });

  it("成功時は partial=false で ids 全件返る", async () => {
    const x = new MockXClient();
    const r = await x.postThread(["a", "b"]);
    expect(r.partial).toBe(false);
    expect(r.ids.length).toBe(2);
  });
});
