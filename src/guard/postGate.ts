import type { LlmClient } from "../llm/types.js";
import type { GuardConfig, ModerationConfig } from "../config/loadConfig.js";
import type { Dossier } from "../persona/dossierSchema.js";
import type { CorpusDoc } from "../persona/indexes.js";
import type { GuardViolation } from "../types.js";
import { checkVerbatim, prepareCorpus, type PreparedCorpus } from "./verbatim.js";
import { moderate, type ModerationContext, type ModerationResult, type Verdict } from "./moderation.js";

/**
 * 投稿前ゲート（docs/01 §1 guard ステージ / docs/05 §2）。
 * 核の外で、最終 publicText を「逐語再チェック＋独立モデレーション（安全＋アナクロ）」で検閲する。
 * 全出力がここを通る（バイパス無し）。逐語違反/安全block/アナクロは block。
 */
export interface PostGateResult {
  verdict: Verdict;
  moderation: ModerationResult;
  verbatim: GuardViolation[];
  rationale: string;
}

export interface PostGateDeps {
  llm: LlmClient;
  moderation: ModerationConfig;
  guard: GuardConfig;
  dossier: Dossier;
  corpus: CorpusDoc[];
}

export class PostGate {
  private readonly prepared: PreparedCorpus;
  constructor(private readonly deps: PostGateDeps) {
    this.prepared = prepareCorpus(deps.corpus);
  }

  async check(publicText: string, ctx: Omit<ModerationContext, "publicText"> = {}): Promise<PostGateResult> {
    const verbatim = checkVerbatim(
      publicText,
      {
        blocklist: this.deps.dossier.verbatim_blocklist,
        corpus: this.deps.corpus,
        config: this.deps.guard.verbatim,
      },
      this.prepared,
    );
    const moderation = await moderate(this.deps.llm, this.deps.moderation, this.deps.dossier, {
      publicText,
      ...ctx,
    });

    // 逐語違反は無条件 block（核の retry を通り抜けた最終担保）。
    let verdict: Verdict = moderation.verdict;
    if (verbatim.length > 0) verdict = "block";

    const rationale = [
      verbatim.length ? `逐語違反 ${verbatim.length}件（${verbatim.map((v) => v.span).join("・")}）` : "",
      moderation.rationale,
    ]
      .filter(Boolean)
      .join(" / ");

    return { verdict, moderation, verbatim, rationale };
  }
}
