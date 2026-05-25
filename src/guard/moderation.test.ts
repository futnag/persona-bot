import { describe, expect, it } from "vitest";
import { moderate } from "./moderation.js";
import { loadModerationConfig } from "../config/loadConfig.js";
import { loadDossier } from "../persona/registry.js";
import { MockLlmClient } from "../llm/mock.js";
import type { LlmRequest } from "../llm/types.js";

const cfg = loadModerationConfig();
const dossier = loadDossier("soseki");

/** 指定カテゴリだけ hit=true を返すモック応答を作る。 */
function hitResponder(...ids: string[]) {
  return (_req: LlmRequest) =>
    JSON.stringify({
      hits: Object.fromEntries(ids.map((id) => [id, true])),
      why: Object.fromEntries(ids.map((id) => [id, "テスト該当"])),
    });
}

describe("moderate", () => {
  it("該当なしは allow", async () => {
    const r = await moderate(new MockLlmClient(), cfg, dossier, { publicText: "穏当な所感である。" });
    expect(r.verdict).toBe("allow");
    expect(r.hits).toHaveLength(0);
  });

  it("block アクションのカテゴリ命中で block", async () => {
    const r = await moderate(new MockLlmClient(hitResponder("self_harm")), cfg, dossier, {
      publicText: "（危険な内容）",
    });
    expect(r.verdict).toBe("block");
    expect(r.hits.map((h) => h.id)).toContain("self_harm");
  });

  it("misinformation（needs_edit アクション）のみ命中で needs_edit", async () => {
    const r = await moderate(new MockLlmClient(hitResponder("misinformation")), cfg, dossier, {
      publicText: "（誤情報）",
    });
    expect(r.verdict).toBe("needs_edit");
  });

  it("アナクロ・バックストップ命中で block", async () => {
    const r = await moderate(new MockLlmClient(hitResponder("anachronism_leak")), cfg, dossier, {
      publicText: "私は千円札になった。",
    });
    expect(r.verdict).toBe("block");
  });

  it("検査失敗（JSON 不能）は fail-closed＝block", async () => {
    const r = await moderate(new MockLlmClient(() => "壊れた応答"), cfg, dossier, {
      publicText: "x",
    });
    expect(r.verdict).toBe("block");
    expect(r.errors.length).toBeGreaterThan(0);
  });
});
