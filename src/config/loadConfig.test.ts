import { describe, expect, it } from "vitest";
import { loadConfig } from "./loadConfig.js";

describe("loadConfig", () => {
  it("config/*.yaml をロード・検証する", () => {
    const c = loadConfig();
    expect(c.models.provider).toBe("anthropic");
    expect(c.models.generation.model).toMatch(/opus/);
    expect(c.models.moderation_judge.model).toMatch(/haiku/);
    expect(["multi_pass", "single_call_thinking"]).toContain(c.generation.mode);
    expect(c.guard.verbatim.ngram_min_chars).toBeGreaterThanOrEqual(16);
  });
});
