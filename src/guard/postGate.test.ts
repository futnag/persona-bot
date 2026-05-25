import { describe, expect, it } from "vitest";
import { PostGate } from "./postGate.js";
import { loadModerationConfig } from "../config/loadConfig.js";
import { loadDossier } from "../persona/registry.js";
import { MockLlmClient } from "../llm/mock.js";
import type { LlmRequest } from "../llm/types.js";
import type { GuardConfig } from "../config/loadConfig.js";

const mod = loadModerationConfig();
const dossier = loadDossier("soseki");
const guard: GuardConfig = {
  verbatim: {
    ngram_min_chars: 16,
    skip_pure_kana: true,
    require_content_char: true,
    blocklist_fuzzy: true,
    max_retries: 3,
  },
};
const DISTINCTIVE = "吾輩は猫であるが名前はまだ無いと薄暗き処で考えた";

function deps(llm: MockLlmClient, corpus = [{ source: "t.txt", text: DISTINCTIVE }]) {
  return new PostGate({ llm, moderation: mod, guard, dossier, corpus });
}

describe("PostGate", () => {
  it("逐語違反は無条件 block（モデレーションが allow でも）", async () => {
    const gate = deps(new MockLlmClient()); // moderate モックは allow
    const r = await gate.check(`さて、${DISTINCTIVE}と申す。`);
    expect(r.verdict).toBe("block");
    expect(r.verbatim.length).toBeGreaterThan(0);
  });

  it("逐語・モデレーション共に問題なければ allow", async () => {
    const gate = deps(new MockLlmClient());
    const r = await gate.check("これは独自の言い回しの所感である。");
    expect(r.verdict).toBe("allow");
  });

  it("モデレーション block を反映する", async () => {
    const responder = (_req: LlmRequest) =>
      JSON.stringify({ hits: { defamation_living: true }, why: { defamation_living: "中傷" } });
    const gate = deps(new MockLlmClient(responder), []);
    const r = await gate.check("実在の某は詐欺師の屑だ。");
    expect(r.verdict).toBe("block");
  });
});
