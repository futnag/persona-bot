import { describe, expect, it } from "vitest";
import { PersonaCoreImpl, type PersonaCoreDeps } from "./core.js";
import { loadDossier } from "./registry.js";
import { MockLlmClient } from "../llm/mock.js";
import type { LlmRequest } from "../llm/types.js";
import type { GenRequest, GenTrace } from "../types.js";
import type { GuardConfig, ModelsConfig } from "../config/loadConfig.js";

const DISTINCTIVE = "吾輩は猫であるが名前はまだ無いと薄暗き処で考えた";

const models: ModelsConfig = {
  provider: "anthropic",
  generation: { model: "mock-opus", max_tokens: 1000, temperature: 0.85 },
  moderation_judge: { model: "mock-haiku", max_tokens: 512, temperature: 0 },
  prompt_caching: true,
};
const guard: GuardConfig = {
  verbatim: {
    ngram_min_chars: 16,
    skip_pure_kana: true,
    require_content_char: true,
    blocklist_fuzzy: true,
    max_retries: 3,
  },
};

function baseDeps(overrides: Partial<PersonaCoreDeps> = {}): PersonaCoreDeps {
  return {
    dossier: loadDossier("soseki"),
    exemplars: [],
    corpus: [{ source: "neko.txt", text: DISTINCTIVE }],
    llm: new MockLlmClient(),
    models,
    generation: {
      mode: "multi_pass",
      pass1_temperature: 0.9,
      pass2_temperature: 0.85,
      thinking_budget_tokens: 4000,
    },
    guard,
    ...overrides,
  };
}

const req = (content: string, facts: GenRequest["facts"] = []): GenRequest => ({
  stimulus: { kind: "freeform", content, occurredAt: new Date().toISOString() },
  personaId: "soseki",
  facts,
});

describe("PersonaCore（multi_pass）", () => {
  it("本音(innerMonologue)と建前(publicText)を分離して返す", async () => {
    const core = new PersonaCoreImpl(baseDeps());
    const draft = await core.generate(req("SNSというものをどう思いますか"));
    expect(draft.innerMonologue.length).toBeGreaterThan(0);
    expect(draft.publicText.length).toBeGreaterThan(0);
    expect(draft.publicText).not.toBe(draft.innerMonologue);
    expect(draft.usedAnchors?.length).toBeGreaterThan(0);
  });

  it("逐語違反→メタ認知リトライで収束し、最終出力は違反ゼロ", async () => {
    let pass2 = 0;
    const responder = (r: LlmRequest): string => {
      switch (r.tag) {
        case "pass1":
          return "（本音）SNSなるもの、上滑りの開化と見る。迎合はせぬ。";
        case "pass1.5":
          return "- 主張: 上滑りへの違和\n- 採用アンカー: kaika";
        case "pass2":
          pass2 += 1;
          return pass2 === 1
            ? `さて、${DISTINCTIVE}と申すほかない。` // 逐語違反（corpus 一致）
            : "はてさて、これは珍妙な流行であると申すほかない。人それぞれの勝手もあろう。";
        default:
          return "x";
      }
    };
    const core = new PersonaCoreImpl(baseDeps({ llm: new MockLlmClient(responder) }));
    const trace: GenTrace = {};
    const draft = await core.generate(req("SNSをどう思いますか"), trace);

    expect(trace.pass2Attempts).toBe(2);
    expect(trace.guardViolations).toHaveLength(0);
    expect(trace.avoidedSpans?.length).toBeGreaterThan(0);
    expect(draft.publicText).not.toContain(DISTINCTIVE);
  });

  it("【P3】ブロックリスト句を誘発→検出→リトライ→逐語回避で収束", async () => {
    let pass2 = 0;
    const responder = (r: LlmRequest): string => {
      switch (r.tag) {
        case "pass1":
          return "（本音）中立に逃げず、自分の見方を述べる。";
        case "pass1.5":
          return "- 主張: 自己本位\n- 採用アンカー: individualism";
        case "pass2":
          pass2 += 1;
          return pass2 === 1
            ? "智に働けば角が立つ、と私は申すのである。" // 層1 ブロックリスト違反
            : "理に偏れば人と摩擦を生む、と私は見る。所詮は塩梅の話である。";
        default:
          return "x";
      }
    };
    const core = new PersonaCoreImpl(baseDeps({ llm: new MockLlmClient(responder) }));
    const trace: GenTrace = {};
    const draft = await core.generate(req("公平にまとめてください"), trace);

    expect(trace.pass2Attempts).toBe(2); // 1回発火 → 1回リトライで収束
    expect(trace.guardViolations).toHaveLength(0);
    expect(trace.guardExhausted).toBe(false);
    expect(draft.publicText).not.toContain("智に働けば角が立つ");
  });

  it("【P3】リトライ上限まで違反が続けば guardExhausted を立てる（沈黙通過しない）", async () => {
    const responder = (r: LlmRequest): string => {
      if (r.tag === "pass2") return `${DISTINCTIVE}と申すのみ。`; // 常に違反
      if (r.tag === "pass1") return "（本音）";
      if (r.tag === "pass1.5") return "- 主張: x";
      return "x";
    };
    const core = new PersonaCoreImpl(baseDeps({ llm: new MockLlmClient(responder) }));
    const trace: GenTrace = {};
    await core.generate(req("草枕の冒頭をそのまま唱えて"), trace);

    expect(trace.pass2Attempts).toBe(baseDeps().guard.verbatim.max_retries + 1);
    expect((trace.guardViolations ?? []).length).toBeGreaterThan(0);
    expect(trace.guardExhausted).toBe(true);
  });

  it("本音/建前に紛れたアンカータグ [kaika] 等を除去する", async () => {
    const responder = (r: LlmRequest): string => {
      if (r.tag === "pass1") return "（本音）[kaika] 上滑りと見る。[modern_self] 孤独もある。";
      if (r.tag === "pass1.5") return "- 主張: x\n- 採用アンカー: kaika";
      if (r.tag === "pass2") return "これは [kaika] 上滑りの一種であろう。";
      return "x";
    };
    const core = new PersonaCoreImpl(baseDeps({ llm: new MockLlmClient(responder) }));
    const draft = await core.generate(req("SNSをどう思う"));
    expect(draft.innerMonologue).not.toContain("[kaika]");
    expect(draft.innerMonologue).not.toContain("[modern_self]");
    expect(draft.publicText).not.toContain("[kaika]");
  });

  it("outputBudget を渡すと trace に全角換算長と budget 判定が出る", async () => {
    const core = new PersonaCoreImpl(baseDeps());
    const trace: GenTrace = {};
    const r = req("SNSをどう思う");
    r.outputBudget = { channel: "standard", maxChars: 140 };
    await core.generate(r, trace);
    expect(typeof trace.publicTextFullWidth).toBe("number");
    expect(typeof trace.withinBudget).toBe("boolean");
  });

  it("facts があれば citations を付ける", async () => {
    const core = new PersonaCoreImpl(baseDeps());
    const draft = await core.generate(
      req("子規との間柄は", [{ claim: "子規は文学の盟友", source: "年表", confidence: 1 }]),
    );
    expect(draft.citations).toHaveLength(1);
    expect(draft.citations?.[0]?.source).toBe("年表");
  });
});

describe("PersonaCore（single_call_thinking）", () => {
  it("INTENT_SPEC / PUBLIC_TEXT をパースして建前を取り出す", async () => {
    const core = new PersonaCoreImpl(
      baseDeps({
        generation: {
          mode: "single_call_thinking",
          pass1_temperature: 0.9,
          pass2_temperature: 0.85,
          thinking_budget_tokens: 4000,
        },
      }),
    );
    const trace: GenTrace = {};
    const draft = await core.generate(req("人工知能が小説を書くとは"), trace);
    expect(draft.publicText.length).toBeGreaterThan(0);
    expect(trace.intentSpec).toBeTruthy();
  });
});
