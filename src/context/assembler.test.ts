import { describe, expect, it } from "vitest";
import { ContextAssembler } from "./assembler.js";
import { loadDossier } from "../persona/registry.js";
import { MockLlmClient } from "../llm/mock.js";
import type { ChannelsConfig, DiversityConfig } from "../config/loadConfig.js";
import type { Stimulus } from "../types.js";

const channels: ChannelsConfig = {
  default: "standard",
  channels: {
    standard: { max_chars: 140, note: "単発で。" },
    long: { max_chars: 800, note: "" },
  },
};
const diversity: DiversityConfig = { enabled: true, recency_window: 5 };

const stim = (content: string, kind: Stimulus["kind"] = "freeform"): Stimulus => ({
  kind,
  content,
  occurredAt: new Date().toISOString(),
});

describe("ContextAssembler", () => {
  it("チャネルから outputBudget を解決して注入する", async () => {
    const a = new ContextAssembler(loadDossier("soseki"), [], channels, diversity);
    expect((await a.build(stim("本名は？"))).outputBudget?.maxChars).toBe(140);
    expect((await a.build(stim("本名は？"), { channel: "long" })).outputBudget?.maxChars).toBe(800);
  });

  it("キーワード一致でアンカーを routedAnchors に入れる", async () => {
    const a = new ContextAssembler(loadDossier("soseki"), [], channels, diversity);
    expect((await a.build(stim("SNSをどう思いますか"))).routedAnchors).toContain("kaika");
  });

  it("【P2】直近で使ったアンカー/モチーフを次回避ける（recency 多様化）", async () => {
    const a = new ContextAssembler(loadDossier("soseki"), [], channels, diversity);
    await a.build(stim("近代化を急ぐべきですか"));
    a.recordUsage("外発的な上滑りである。博士号も辞した。", ["kaika"]);

    const req = await a.build(stim("あいうえお"));
    expect(req.routedAnchors).not.toContain("kaika");
    expect(req.routedAnchors?.length).toBeGreaterThan(0);
    expect(req.taskHint).toContain("上滑り");
    expect(req.taskHint).toContain("博士号");
  });

  it("diversity 無効時は recency を適用しない", async () => {
    const a = new ContextAssembler(loadDossier("soseki"), [], channels, {
      enabled: false,
      recency_window: 5,
    });
    a.recordUsage("外発的な上滑りである。", ["kaika"]);
    const req = await a.build(stim("近代化を急ぐべきですか"));
    expect(req.routedAnchors).toContain("kaika");
    expect(req.taskHint ?? "").not.toContain("上滑り");
  });

  describe("period-framing（M3）", () => {
    const framer = { llm: new MockLlmClient(), model: "mock-haiku" };

    it("kind:news は framedStimulus を注入し、生 stimulus を保持する", async () => {
      const a = new ContextAssembler(loadDossier("soseki"), [], channels, diversity, framer);
      const s = stim("AIが小説を書いた", "news");
      const req = await a.build(s);
      expect(req.framedStimulus?.rendering).toBeTruthy();
      expect(req.framedStimulus?.foreignTerms?.length).toBeGreaterThan(0);
      expect(req.stimulus.content).toBe("AIが小説を書いた"); // 生は保持（M4/出典用）
    });

    it("framedStimulus.rendering は foreignTerms（現代語）を含まない（脱近代化）", async () => {
      const a = new ContextAssembler(loadDossier("soseki"), [], channels, diversity, framer);
      const req = await a.build(stim("生成AIとSNSが話題", "news"));
      const r = req.framedStimulus!;
      for (const t of r.foreignTerms ?? []) expect(r.rendering).not.toContain(t);
    });

    it("kind:freeform はフレーミングしない（gold_set 非回帰）", async () => {
      const a = new ContextAssembler(loadDossier("soseki"), [], channels, diversity, framer);
      const req = await a.build(stim("SNSをどう思いますか", "freeform"));
      expect(req.framedStimulus).toBeUndefined();
    });

    it("framer 未注入なら news でもフレーミングしない", async () => {
      const a = new ContextAssembler(loadDossier("soseki"), [], channels, diversity);
      const req = await a.build(stim("AIが小説を書いた", "news"));
      expect(req.framedStimulus).toBeUndefined();
    });
  });
});
