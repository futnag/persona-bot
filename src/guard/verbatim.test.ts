import { describe, expect, it } from "vitest";
import { buildRetryInstruction, checkVerbatim } from "./verbatim.js";
import type { GuardConfig } from "../config/loadConfig.js";

const cfg: GuardConfig["verbatim"] = {
  ngram_min_chars: 16,
  skip_pure_kana: true,
  require_content_char: true,
  blocklist_fuzzy: true,
  max_retries: 3,
};

describe("checkVerbatim 層1 ブロックリスト", () => {
  it("有名句（短くても）を検出する", () => {
    const v = checkVerbatim(
      "私はこう思う。智に働けば角が立つ、とね。",
      { blocklist: ["智に働けば角が立つ"], corpus: [], config: cfg },
    );
    expect(v.some((x) => x.layer === "blocklist")).toBe(true);
  });

  it("fuzzy：句読点が混じっても近似一致する", () => {
    const v = checkVerbatim(
      "智に働けば、角が立つ。",
      { blocklist: ["智に働けば角が立つ"], corpus: [], config: cfg },
    );
    expect(v.some((x) => x.layer === "blocklist")).toBe(true);
  });
});

describe("checkVerbatim 層2 distinctive n-gram", () => {
  const distinctive = "吾輩は猫であるが名前はまだ無いのだと薄暗い所で考えた";
  it("16字以上・内容語を含む逐語一致を検出し span を伸ばす", () => {
    const v = checkVerbatim(`さて、${distinctive}。`, {
      blocklist: [],
      corpus: [{ source: "neko.txt", text: distinctive }],
      config: cfg,
    });
    const ng = v.find((x) => x.layer === "ngram");
    expect(ng).toBeTruthy();
    expect(ng!.span.length).toBeGreaterThanOrEqual(16);
    expect(distinctive).toContain(ng!.span);
  });

  it("純ひらがなの長連は足切りされる（誤検出しない）", () => {
    const kana = "やっぱりそうだよねそうだよねそうだよね";
    const v = checkVerbatim(kana, {
      blocklist: [],
      corpus: [{ source: "k.txt", text: kana }],
      config: cfg,
    });
    expect(v.filter((x) => x.layer === "ngram")).toHaveLength(0);
  });
});

describe("buildRetryInstruction", () => {
  it("違反 span を名指しで回避させる文を作る", () => {
    const msg = buildRetryInstruction([{ span: "智に働けば角が立つ", layer: "blocklist" }]);
    expect(msg).toContain("智に働けば角が立つ");
    expect(msg).toContain("使ってはならない");
  });
});
