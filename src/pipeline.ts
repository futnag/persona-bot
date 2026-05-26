import type { Draft, GenTrace, PersonaCore, PostIntent, Stimulus } from "./types.js";
import type { ContextAssembler, BuildOptions } from "./context/assembler.js";
import type { PostGate, PostGateResult } from "./guard/postGate.js";
import type { Verdict } from "./guard/moderation.js";
import { toPostIntent } from "./output/postIntent.js";
import type { IApproval, ApprovalResult } from "./approval/index.js";
import type { IKillswitch } from "./safety/killswitch/index.js";
import type { IAuditLog } from "./store/audit/index.js";
import type { IXClient } from "./io/out/x/index.js";
import type { XConfig } from "./config/loadConfig.js";
import { createHash } from "node:crypto";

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

// ── M5: 一気通貫フロー（生成→ゲート→承認→killswitch→X 投稿→監査） ────────────────────────
export interface FullFlowDeps {
  /** 生成＋ゲート部分の deps（既存）。 */
  pipeline: PipelineDeps;
  /** 承認キュー（Discord 等）。 */
  approval: IApproval;
  /** Killswitch（投稿前再チェックの race 防止）。 */
  killswitch: IKillswitch;
  /** 監査ログ（各 phase を記録）。 */
  audit: IAuditLog;
  /** X 出力アダプタ（実投稿または MockXClient）。 */
  x: IXClient;
  /** X 設定（dryRun・killswitch_recheck_before_post 等）。 */
  xConfig: XConfig;
  /** ペルソナ ID（監査キー）。 */
  personaId: string;
}

export interface FullFlowResult {
  pipeline: PipelineResult;
  approval?: ApprovalResult;
  posted: boolean;
  dryRun: boolean;
  postId?: string;
  postIds?: string[]; // thread の全 ID
  skipReason?:
    | "gate_block"
    | "approval_reject"
    | "approval_timeout"
    | "approval_kill"
    | "killswitch_pre"
    | "killswitch_recheck"
    | "partial_thread"
    | "post_error";
  error?: string;
}

function idempotencyKey(personaId: string, stimulus: Stimulus, draft: Draft): string {
  const h = createHash("sha256")
    .update(personaId)
    .update("\n")
    .update(stimulus.occurredAt)
    .update("\n")
    .update(draft.publicText)
    .digest("hex")
    .slice(0, 16);
  return `${personaId}:${h}`;
}

export async function runFullFlow(
  stimulus: Stimulus,
  buildOpts: BuildOptions,
  deps: FullFlowDeps,
): Promise<FullFlowResult> {
  const { personaId, audit } = deps;

  // 0) 初手 killswitch（早期遮断）
  if (await deps.killswitch.isEnabled()) {
    await audit.append({
      personaId,
      phase: "killswitch",
      verdict: "blocked",
      summary: "pre-flow killswitch enabled — no generation",
      extra: { stage: "pre" },
    });
    return {
      pipeline: { stimulus, draft: { innerMonologue: "", publicText: "" }, trace: {}, attempts: 0, gateHistory: [], finalVerdict: "block", blocked: true, alert: true },
      posted: false,
      dryRun: deps.xConfig.dryRun,
      skipReason: "killswitch_pre",
    };
  }

  // 1) 生成＋ゲート
  const pipe = await runPipeline(stimulus, buildOpts, deps.pipeline);
  await audit.append({
    personaId,
    phase: "generation",
    summary: pipe.draft.publicText.slice(0, 120),
    extra: { attempts: pipe.attempts, framed: pipe.framed?.rendering?.slice(0, 120) },
  });
  await audit.append({
    personaId,
    phase: "gate",
    verdict: pipe.finalVerdict,
    summary: pipe.gateHistory.at(-1)?.rationale ?? "(no gate result)",
    extra: { attempts: pipe.attempts, blocked: pipe.blocked, alert: pipe.alert },
  });

  if (!pipe.postIntent || pipe.finalVerdict !== "allow") {
    return { pipeline: pipe, posted: false, dryRun: deps.xConfig.dryRun, skipReason: "gate_block" };
  }

  // 2) 承認
  const approval = await deps.approval.request({
    personaId,
    publicText: pipe.draft.publicText,
    ...(stimulus.content ? { stimulus: stimulus.content } : {}),
    ...(stimulus.source ? { source: stimulus.source } : {}),
    ...(pipe.gateHistory.at(-1)?.rationale ? { gateRationale: pipe.gateHistory.at(-1)!.rationale } : {}),
    labels: [`dryRun=${deps.xConfig.dryRun}`, `${pipe.postIntent.type}×${pipe.postIntent.segments.length}`],
  });
  await audit.append({
    personaId,
    phase: "approval",
    verdict: approval.verdict,
    summary: `reviewer=${approval.reviewer ?? "-"}${approval.reason ? ` reason=${approval.reason}` : ""}`,
    ...(approval.messageId ? { extra: { messageId: approval.messageId } } : {}),
  });

  if (approval.verdict === "kill") {
    await deps.killswitch.set(true, `Discord kill by ${approval.reviewer ?? "(unknown)"}`);
    await audit.append({ personaId, phase: "killswitch", verdict: "on", summary: "set by approval", extra: { reviewer: approval.reviewer } });
    return { pipeline: pipe, approval, posted: false, dryRun: deps.xConfig.dryRun, skipReason: "approval_kill" };
  }
  if (approval.verdict === "reject") {
    return { pipeline: pipe, approval, posted: false, dryRun: deps.xConfig.dryRun, skipReason: "approval_reject" };
  }
  if (approval.verdict === "timeout") {
    return { pipeline: pipe, approval, posted: false, dryRun: deps.xConfig.dryRun, skipReason: "approval_timeout" };
  }

  // 3) Killswitch 再チェック（承認後 race 防止）
  if (deps.xConfig.killswitch_recheck_before_post && (await deps.killswitch.isEnabled())) {
    await audit.append({
      personaId,
      phase: "killswitch",
      verdict: "blocked",
      summary: "recheck blocked post after approval",
      extra: { stage: "post-approval" },
    });
    return { pipeline: pipe, approval, posted: false, dryRun: deps.xConfig.dryRun, skipReason: "killswitch_recheck" };
  }

  // 4) X 投稿（postIntent 駆動・冪等キー付き・dryRun は xConfig 由来）
  const key = idempotencyKey(personaId, stimulus, pipe.draft);
  const pi = pipe.postIntent;
  try {
    if (pi.type === "thread") {
      const r = await deps.x.postThread(pi.segments, { idempotencyKey: key, dryRun: deps.xConfig.dryRun });
      if (r.partial) {
        // 未完マーク＋停止：killswitch 連動（01 §8-5）
        await deps.killswitch.set(true, `partial thread failure at ${r.failedAt}`);
        await audit.append({
          personaId,
          phase: "post",
          verdict: "fail",
          summary: `partial thread at ${r.failedAt}（killswitch ON）`,
          extra: { ids: r.ids, rolledBack: r.rolledBack ?? [] },
        });
        return { pipeline: pipe, approval, posted: false, dryRun: deps.xConfig.dryRun, skipReason: "partial_thread", postIds: r.ids };
      }
      await audit.append({
        personaId,
        phase: "post",
        verdict: "ok",
        postId: r.ids[0]!,
        summary: `thread×${r.ids.length}: ${pi.segments[0]!.slice(0, 80)}`,
        extra: { ids: r.ids, dryRun: deps.xConfig.dryRun },
      });
      return { pipeline: pipe, approval, posted: true, dryRun: deps.xConfig.dryRun, postId: r.ids[0]!, postIds: r.ids };
    } else {
      const r = await deps.x.post(pi.segments[0]!, { idempotencyKey: key, dryRun: deps.xConfig.dryRun });
      await audit.append({
        personaId,
        phase: "post",
        verdict: "ok",
        postId: r.id,
        summary: pi.segments[0]!.slice(0, 80),
        extra: { dryRun: deps.xConfig.dryRun, url: r.url },
      });
      return { pipeline: pipe, approval, posted: true, dryRun: deps.xConfig.dryRun, postId: r.id, postIds: [r.id] };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await audit.append({ personaId, phase: "post", verdict: "fail", summary: msg });
    return { pipeline: pipe, approval, posted: false, dryRun: deps.xConfig.dryRun, skipReason: "post_error", error: msg };
  }
}
