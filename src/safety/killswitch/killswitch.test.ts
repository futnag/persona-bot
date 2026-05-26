import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileKillswitch, InMemoryKillswitch } from "./index.js";

function tmpPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "ks-"));
  return join(dir, ".killswitch");
}

describe("FileKillswitch", () => {
  it("set→isEnabled→unset の往復", async () => {
    const p = tmpPath();
    const ks = new FileKillswitch(p);
    expect(await ks.isEnabled()).toBe(false);
    await ks.set(true, "テスト");
    expect(await ks.isEnabled()).toBe(true);
    expect(ks.reason()).toMatch(/テスト/);
    await ks.set(false);
    expect(await ks.isEnabled()).toBe(false);
    rmSync(join(p, ".."), { recursive: true, force: true });
  });
});

describe("InMemoryKillswitch", () => {
  it("メモリ実装も同じインターフェース", async () => {
    const ks = new InMemoryKillswitch();
    expect(await ks.isEnabled()).toBe(false);
    await ks.set(true, "x");
    expect(await ks.isEnabled()).toBe(true);
    expect(ks.label()).toBe("mem:killswitch");
  });
});
