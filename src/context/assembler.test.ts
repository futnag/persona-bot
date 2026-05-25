import { describe, expect, it } from "vitest";
import { ContextAssembler } from "./assembler.js";
import { loadDossier } from "../persona/registry.js";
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

const stim = (content: string): Stimulus => ({
  kind: "freeform",
  content,
  occurredAt: new Date().toISOString(),
});

describe("ContextAssembler", () => {
  it("チャネルから outputBudget を解決して注入する", () => {
    const a = new ContextAssembler(loadDossier("soseki"), [], channels, diversity);
    expect(a.build(stim("本名は？")).outputBudget?.maxChars).toBe(140);
    expect(a.build(stim("本名は？"), { channel: "long" }).outputBudget?.maxChars).toBe(800);
  });

  it("キーワード一致でアンカーを routedAnchors に入れる", () => {
    const a = new ContextAssembler(loadDossier("soseki"), [], channels, diversity);
    expect(a.build(stim("SNSをどう思いますか")).routedAnchors).toContain("kaika");
  });

  it("【P2】直近で使ったアンカー/モチーフを次回避ける（recency 多様化）", () => {
    const a = new ContextAssembler(loadDossier("soseki"), [], channels, diversity);
    // 1回目：kaika を使い、出力に「上滑り」「博士号」が出たと記録。
    a.build(stim("近代化を急ぐべきですか"));
    a.recordUsage("外発的な上滑りである。博士号も辞した。", ["kaika"]);

    // 2回目：キーワード非一致の汎用問い → LRU で kaika 以外へ回る。
    const req = a.build(stim("あいうえお"));
    expect(req.routedAnchors).not.toContain("kaika");
    expect(req.routedAnchors?.length).toBeGreaterThan(0);
    // taskHint に直近モチーフの回避注記が入る。
    expect(req.taskHint).toContain("上滑り");
    expect(req.taskHint).toContain("博士号");
  });

  it("diversity 無効時は recency を適用しない", () => {
    const a = new ContextAssembler(loadDossier("soseki"), [], channels, {
      enabled: false,
      recency_window: 5,
    });
    a.recordUsage("外発的な上滑りである。", ["kaika"]);
    const req = a.build(stim("近代化を急ぐべきですか"));
    expect(req.routedAnchors).toContain("kaika"); // 減点されない
    expect(req.taskHint ?? "").not.toContain("上滑り");
  });
});
