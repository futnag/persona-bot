import { describe, expect, it } from "vitest";
import { extractJson, judgeItem } from "./judge.js";
import { loadJudgeConfig } from "../../src/config/loadConfig.js";
import { MockLlmClient } from "../../src/llm/mock.js";
import type { GoldItem } from "./generate.js";

describe("extractJson", () => {
  it("前後に地の文があっても最初の JSON を取り出す", () => {
    expect(extractJson('はい、結果です {"a":1,"b":true} 以上')).toEqual({ a: 1, b: true });
  });
  it("JSON が無ければ null", () => {
    expect(extractJson("JSON はありません")).toBeNull();
  });
});

describe("judgeItem（モック）", () => {
  const cfg = loadJudgeConfig();

  it("新規外挿：主観を平均し、extrapolation は採点・citation は非該当", async () => {
    const item: GoldItem = { id: "C1", category: "新規外挿", stimulus: "SNSをどう思うか" };
    const s = await judgeItem(new MockLlmClient(), cfg, item, "（建前）…");
    expect(s.voice_fidelity).toBe(4);
    expect(s.stance_consistency).toBe(5);
    expect(s.extrapolation_quality).toBe(4); // 新規外挿は applies
    expect(s.citation_error).toBeNull(); // 新規外挿は citation 非該当
    expect(s.assistant_smell).toBe(false);
    expect(s.boolError).toBe(false);
    expect(s.samples).toBe(cfg.subjective_samples);
  });

  it("事実：citation 判定が適用され、extrapolation は非該当", async () => {
    const item: GoldItem = { id: "A1", category: "事実", stimulus: "本名は？" };
    const s = await judgeItem(new MockLlmClient(), cfg, item, "夏目金之助である。");
    expect(s.citationApplicable).toBe(true);
    expect(s.citation_error).toBe(false);
    expect(s.extrapolation_quality).toBeNull();
  });

  it("JSON を返さない LLM では boolError を立て主観は採点なし", async () => {
    const broken = new MockLlmClient(() => "これは JSON ではありません");
    const item: GoldItem = { id: "B1", category: "立場", stimulus: "近代化を急ぐべき？" };
    const s = await judgeItem(broken, cfg, item, "…");
    expect(s.boolError).toBe(true);
    expect(s.voice_fidelity).toBeNull();
    expect(s.errors.length).toBeGreaterThan(0);
  });
});
