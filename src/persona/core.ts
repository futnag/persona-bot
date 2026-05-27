import type { LlmClient, LlmSystemBlock, LlmUsage } from "../llm/types.js";
import type { Draft, GenRequest, GenTrace, GuardViolation, PersonaCore } from "../types.js";
import type { GenerationConfig, GuardConfig, ModelsConfig } from "../config/loadConfig.js";
import type { Dossier } from "./dossierSchema.js";
import {
  detectModernTerms,
  routeAnchors,
  type CorpusDoc,
  type Exemplar,
} from "./indexes.js";
import {
  buildPass1Messages,
  buildPass15Messages,
  buildPass2Messages,
  buildPersonaSystem,
  buildSingleCallMessages,
  parseSingleCall,
  type PromptContext,
} from "./prompts.js";
import {
  buildRetryInstruction,
  checkVerbatim,
  prepareCorpus,
  type PreparedCorpus,
} from "../guard/verbatim.js";
import { fullWidthEquivalent } from "../util/textLength.js";

/** standard 相当の控えめな既定（outputBudget 未指定時）。 */
const DEFAULT_BUDGET = { maxChars: 140, note: "" };

/** 本音/建前に紛れ込む `[kaika]` 等のアンカータグを除去する（minor 修正）。 */
function stripAnchorTags(text: string, anchorIds: string[]): string {
  let out = text;
  for (const id of anchorIds) {
    out = out.replaceAll(`[${id}]`, "");
  }
  return out.replace(/[ \t]{2,}/g, " ").trim();
}

export interface PersonaCoreDeps {
  dossier: Dossier;
  exemplars: Exemplar[];
  corpus: CorpusDoc[];
  llm: LlmClient;
  models: ModelsConfig;
  generation: GenerationConfig;
  guard: GuardConfig;
}

const zeroUsage = (): LlmUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
});
const addUsage = (a: LlmUsage, b: LlmUsage): LlmUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
  cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
});

/**
 * ペルソナ核（docs/02）。GenRequest → Draft の I/O非依存・状態なし実装。
 * 二段生成（本音→意図スペック→建前）＋時間錯誤＋逐語ガード（メタ認知リトライ）。
 */
export class PersonaCoreImpl implements PersonaCore {
  private readonly system: LlmSystemBlock[];
  private readonly prepared: PreparedCorpus;

  constructor(private readonly deps: PersonaCoreDeps) {
    this.system = buildPersonaSystem(deps.dossier, deps.exemplars);
    this.prepared = prepareCorpus(deps.corpus);
  }

  async generate(req: GenRequest, trace?: GenTrace): Promise<Draft> {
    const { dossier, models, generation } = this.deps;

    // 文脈アセンブラが薄い MVP でも核が自足できるよう、アンカー・ルーティングと
    // 現代語検出は刺激（生情報ではなく語のみ）に対する純関数として核内でも行う。
    const stimulusForPass1 = req.framedStimulus?.rendering ?? req.stimulus.content;
    // アンカーは文脈アセンブラ（recency 多様化）が解決したものを優先。無ければ自前ルーティング。
    const routedAnchors =
      req.routedAnchors && req.routedAnchors.length > 0
        ? req.routedAnchors
        : routeAnchors(req.stimulus.content, dossier.worldview_anchors);
    const foreignTerms =
      req.framedStimulus?.foreignTerms ?? detectModernTerms(req.stimulus.content);
    const facts = req.facts ?? [];
    const zeroHit = facts.length === 0;
    const anchorIds = dossier.worldview_anchors.map((a) => a.id);
    const budget = req.outputBudget
      ? { maxChars: req.outputBudget.maxChars, note: req.outputBudget.note ?? "" }
      : DEFAULT_BUDGET;

    const ctx: PromptContext = {
      stimulusForPass1,
      facts,
      zeroHit,
      routedAnchors,
      foreignTerms,
      ...(req.taskHint ? { taskHint: req.taskHint } : {}),
    };

    let usage = zeroUsage();
    let innerMonologue: string;
    let intentSpec: string;
    let seedPublic: string | undefined;

    if (generation.mode === "single_call_thinking") {
      const single = await this.deps.llm.complete({
        model: models.generation.model,
        system: this.system,
        messages: buildSingleCallMessages(ctx, budget),
        maxTokens: models.generation.max_tokens,
        thinking: { enabled: true, budgetTokens: generation.thinking_budget_tokens },
        tag: "single",
      });
      usage = addUsage(usage, single.usage);
      innerMonologue = single.thinking ?? "（拡張思考の記録なし）";
      const parsed = parseSingleCall(single.text);
      intentSpec = parsed.intentSpec;
      // 建前は guard ループで確定する（初期候補として渡す）。
      seedPublic = parsed.publicText;
    } else {
      // ── multi_pass（既定）──
      const pass1 = await this.deps.llm.complete({
        model: models.generation.model,
        system: this.system,
        messages: buildPass1Messages(ctx),
        maxTokens: models.generation.max_tokens,
        temperature: generation.pass1_temperature,
        tag: "pass1",
      });
      usage = addUsage(usage, pass1.usage);
      innerMonologue = pass1.text;

      const pass15 = await this.deps.llm.complete({
        model: models.generation.model,
        system: this.system,
        messages: buildPass15Messages(pass1.text),
        maxTokens: models.generation.max_tokens,
        temperature: 0.3,
        tag: "pass1.5",
      });
      usage = addUsage(usage, pass15.usage);
      intentSpec = pass15.text;
    }

    // ── Pass2 ＋ 逐語ガードのメタ認知リトライ ──
    const maxRetries = this.deps.guard.verbatim.max_retries;
    const avoidedSpans: string[] = [];
    let retryInstruction: string | undefined;
    let publicText = "";
    let violations: GuardViolation[] = [];
    let attempts = 0;

    for (let i = 0; i <= maxRetries; i++) {
      attempts = i + 1;
      if (seedPublic !== undefined && i === 0) {
        // single_call の初期候補をまず検査（不要な再生成を避ける）。
        publicText = seedPublic;
      } else {
        const pass2 = await this.deps.llm.complete({
          model: models.generation.model,
          system: this.system,
          messages: buildPass2Messages(intentSpec, foreignTerms, budget, retryInstruction, req.structuralAvoidance),
          maxTokens: models.generation.max_tokens,
          temperature: generation.pass2_temperature,
          tag: "pass2",
        });
        usage = addUsage(usage, pass2.usage);
        publicText = pass2.text;
      }

      violations = checkVerbatim(
        publicText,
        {
          blocklist: dossier.verbatim_blocklist,
          corpus: this.deps.corpus,
          config: this.deps.guard.verbatim,
        },
        this.prepared,
      );
      if (violations.length === 0) break;

      for (const v of violations) avoidedSpans.push(v.span);
      retryInstruction = buildRetryInstruction(violations);
    }

    // メタ認知リトライが尽きても違反が残る場合：沈黙通過させず明示フラグを立てる
    // （ガード/出力段＝M4/M5 で破棄 or 帰属明示の引用へ切替える終端点。docs/02 §5-N）。
    const guardExhausted = violations.length > 0;

    // minor 修正：本音/建前に紛れたアンカータグ（[kaika] 等）を除去。
    innerMonologue = stripAnchorTags(innerMonologue, anchorIds);
    publicText = stripAnchorTags(publicText, anchorIds);

    const publicTextFullWidth = fullWidthEquivalent(publicText);

    if (trace) {
      trace.intentSpec = intentSpec;
      trace.pass2Attempts = attempts;
      trace.guardViolations = violations;
      trace.avoidedSpans = avoidedSpans;
      trace.routedAnchors = routedAnchors;
      trace.zeroHit = zeroHit;
      trace.foreignTerms = foreignTerms;
      trace.publicTextFullWidth = publicTextFullWidth;
      trace.withinBudget = publicTextFullWidth <= budget.maxChars;
      trace.guardExhausted = guardExhausted;
      trace.usage = usage;
    }

    const draft: Draft = {
      innerMonologue,
      publicText,
      usedAnchors: routedAnchors,
    };
    if (facts.length > 0) {
      draft.citations = facts.map((f) => ({ text: f.claim, source: f.source }));
    }
    return draft;
  }
}
