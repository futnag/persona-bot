import { describe, expect, it } from "vitest";
import { toPostIntent } from "./postIntent.js";

describe("toPostIntent", () => {
  it("上限内は単発 post＋再現ラベル＋dryRun", () => {
    const p = toPostIntent("短い所感である。", { maxChars: 140 });
    expect(p.type).toBe("post");
    expect(p.segments).toHaveLength(1);
    expect(p.labels).toContain("再現/シミュレーション");
    expect(p.dryRun).toBe(true);
  });

  it("上限超過は句点でスレッド分割", () => {
    const long = "あ".repeat(120) + "。" + "い".repeat(120) + "。";
    const p = toPostIntent(long, { maxChars: 140 });
    expect(p.type).toBe("thread");
    expect(p.segments.length).toBeGreaterThan(1);
  });
});
