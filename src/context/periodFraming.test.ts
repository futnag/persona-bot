import { describe, expect, it } from "vitest";
import { frameStimulus } from "./periodFraming.js";
import { MockLlmClient } from "../llm/mock.js";
import type { Stimulus } from "../types.js";

const news = (content: string): Stimulus => ({ kind: "news", content, occurredAt: "2025-05-24T00:00:00Z" });

describe("frameStimulus", () => {
  it("rendering と foreignTerms を返す（脱近代化）", async () => {
    const f = await frameStimulus(new MockLlmClient(), "mock-haiku", news("AIが小説を書いた"));
    expect(f?.rendering).toBeTruthy();
    expect(f?.foreignTerms.length).toBeGreaterThan(0);
    // rendering に現代語が残っていないこと
    for (const t of f!.foreignTerms) expect(f!.rendering).not.toContain(t);
  });

  it("JSON を返さない翻訳者では undefined（安全側で生にフォールバック）", async () => {
    const broken = new MockLlmClient(() => "これは JSON ではありません");
    const f = await frameStimulus(broken, "mock-haiku", news("AIニュース"));
    expect(f).toBeUndefined();
  });

  it("例外時も undefined を返す", async () => {
    const throwing = new MockLlmClient(() => {
      throw new Error("network");
    });
    const f = await frameStimulus(throwing, "mock-haiku", news("X"));
    expect(f).toBeUndefined();
  });
});
