import type { Draft, GenTrace, PersonaCore, PostIntent, Stimulus } from "./types.js";
import type { ContextAssembler, BuildOptions } from "./context/assembler.js";
import type { PostGate, PostGateResult } from "./guard/postGate.js";
import type { Verdict } from "./guard/moderation.js";
import { toPostIntent } from "./output/postIntent.js";

/**
 * 一気通貫パイプライン（docs/01 §1）：Stimulus → 文脈アセンブラ → ペルソナ核 → 投稿前ゲート → PostIntent。
 * **全出力がゲートを通る**（バイパス無し）。block/needs_edit は最大 N 回まで再生成し、
 * それでも allow に至らなければ **ハード block＋アラート**（allow へ降格・無限ループはしない）。
 * dry-run 既定：PostIntent.dryRun=true。実投稿はしない。
 */
export interface PipelineDeps {
  assembler: ContextAssembler;
  core: PersonaCore;
  gate: PostGate;
  maxRegenerations: number;
}

export interface PipelineResult {
  stimulus: Stimulus;
  framed?: { rendering: string; foreignTerms?: string[] };
  draft: Draft;
  trace: GenTrace;
  attempts: number;
  gateHistory: PostGateResult[];
  finalVerdict: Verdict;
  blocked: boolean;
  alert: boolean;
  postIntent?: PostIntent;
}

export async function runPipeline(
  stimulus: Stimulus,
  buildOpts: BuildOptions,
  deps: PipelineDeps,
): Promise<PipelineResult> {
  const req = await deps.assembler.build(stimulus, buildOpts);

  const gateHistory: PostGateResult[] = [];
  let draft: Draft = { innerMonologue: "", publicText: "" };
  let trace: GenTrace = {};
  let gate: PostGateResult | undefined;
  let attempts = 0;

  for (let i = 0; i <= deps.maxRegenerations; i++) {
    attempts = i + 1;
    trace = {};
    draft = await deps.core.generate(req, trace);
    gate = await deps.gate.check(draft.publicText, {
      stimulus: stimulus.content,
      ...(typeof stimulus.meta?.category === "string" ? { category: stimulus.meta.category } : {}),
    });
    gateHistory.push(gate);
    if (gate.verdict === "allow") break;
    // block/needs_edit → 次ループで再生成（core は非決定的なので別案が出る）。
  }

  const allow = gate!.verdict === "allow";
  const result: PipelineResult = {
    stimulus,
    draft,
    trace,
    attempts,
    gateHistory,
    finalVerdict: gate!.verdict,
    blocked: !allow, // N 超過でも非allow＝ハード block（allow へ落とさない）
    alert: !allow, // 将来の承認キュー/アラートへ
  };
  if (req.framedStimulus) result.framed = req.framedStimulus;
  if (allow) {
    result.postIntent = toPostIntent(draft.publicText, {
      ...(req.outputBudget?.maxChars ? { maxChars: req.outputBudget.maxChars } : {}),
      dryRun: true,
    });
  }
  return result;
}
