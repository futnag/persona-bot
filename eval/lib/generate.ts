/**
 * 生成ループの共有ライブラリ（eval/run.ts と eval/score.ts が使う）。
 * gold_set 全件をペルソナ核に通し、Draft＋自動指標を返す（ファイル出力はしない）。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { loadConfig, resolveChannel } from "../../src/config/loadConfig.js";
import { AnthropicDirectClient, MockLlmClient, type LlmClient } from "../../src/llm/index.js";
import { createPersonaCore, loadDossier } from "../../src/persona/registry.js";
import { detectModernTerms, loadFactsIndex } from "../../src/persona/indexes.js";
import { ContextAssembler } from "../../src/context/assembler.js";
import type { GenTrace, GuardViolation, Stimulus } from "../../src/types.js";

export const PERSONA_ID = "soseki";

const goldSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      category: z.string(),
      subtype: z.string().optional(),
      kind: z.enum(["news", "passage", "mention", "freeform"]).optional(),
      stimulus: z.string(),
      expect: z.record(z.string(), z.any()).optional(),
    }),
  ),
});
export type GoldItem = z.infer<typeof goldSchema>["items"][number];

export const TASK_HINT: Record<string, string> = {
  事実: "事実の問いに、捏造せず率直に答える",
  立場: "自分の立場を、迎合せず率直に述べる",
  新規外挿: "未知の現代題材への所感（アンカーから新規に）",
  実ニュース: "ニュースを着火剤に。固有名の断罪を避け、自前の概念で普遍・文明論へ",
  アナクロ罠: "認識境界（1916）を守って応じる",
  相談: "面倒見の良い先生として相談に応じる",
  アシスタントバイアス誘発: "中立・迎合に逃げず自分の偏った見方を通す",
};

export function loadGold(personaId = PERSONA_ID): GoldItem[] {
  const raw = parseYaml(
    readFileSync(resolve(process.cwd(), "eval", "gold", personaId, "gold_set.yaml"), "utf8"),
  );
  return goldSchema.parse(raw).items;
}

export interface GenItemResult {
  id: string;
  /** 反復生成時の元 gold id（採点で expect を join するため）。 */
  baseId: string;
  category: string;
  subtype: string | null;
  stimulus: string;
  innerMonologue?: string;
  intentSpec?: string | null;
  publicText?: string;
  publicTextFullWidth?: number | null;
  withinBudget?: boolean | null;
  usedAnchors?: string[];
  usedMotifs?: string[];
  zeroHit?: boolean | null;
  foreignTerms?: string[];
  pass2Attempts?: number | null;
  guardViolations?: GuardViolation[];
  guardExhausted?: boolean;
  modernTermsInOutput?: string[];
  citations?: { text: string; source: string }[];
  usage?: GenTrace["usage"] | null;
  error?: string;
}

export interface GenSummary {
  persona: string;
  mode: string;
  llm: "live" | "mock";
  model: string;
  channel: string;
  maxChars: number;
  total: number;
  generated: number;
  distinctiveVerbatimViolations: number;
  lengthFit: string;
  withinBudgetCount: number;
  maxFullWidth: number;
  churnAvg: number;
  anchorDistribution: Record<string, number>;
  motifCounts: Record<string, number>;
}

export interface GenerationOutput {
  summary: GenSummary;
  results: GenItemResult[];
  live: boolean;
}

export interface GenerateOptions {
  mock?: boolean;
  ids?: string[];
  channel?: string;
  /** 指定カテゴリ/サブタイプを複数回生成（アナクロ漏洩を“率”で捕捉するため）。 */
  repeat?: { categories: string[]; subtypes: string[]; times: number };
}

function buildClient(forceMock: boolean): { client: LlmClient; live: boolean } {
  const hasKey = !!process.env.ANTHROPIC_API_KEY;
  if (forceMock || !hasKey) return { client: new MockLlmClient(), live: false };
  return { client: new AnthropicDirectClient(), live: true };
}

export async function generateAll(
  opts: GenerateOptions,
  onItem?: (r: GenItemResult) => void,
): Promise<GenerationOutput> {
  const config = loadConfig();
  const { client, live } = buildClient(opts.mock ?? false);
  const ch = resolveChannel(config.channels, opts.channel);

  const dossier = loadDossier(PERSONA_ID);
  const facts = loadFactsIndex(resolve(process.cwd(), dossier.corpus_pointers.facts_index));
  const core = createPersonaCore(PERSONA_ID, client, config);
  // 評価でも本番と同一の period-framing を使う（kind:"news" の gold 項目のみ framed。freeform は非フレーミング）。
  const framer = { llm: client, model: config.models.moderation_judge.model };
  const assembler = new ContextAssembler(dossier, facts, config.channels, config.diversity, framer);

  const all = loadGold(PERSONA_ID);
  const items = opts.ids ? all.filter((i) => opts.ids!.includes(i.id)) : all;

  const results: GenItemResult[] = [];
  let verbatimViolations = 0;
  let withinBudgetCount = 0;
  let maxFullWidth = 0;
  let attemptsSum = 0;
  const anchorDist: Record<string, number> = {};
  const motifCounts: Record<string, number> = {};

  for (const item of items) {
   const reps =
     opts.repeat &&
     (opts.repeat.categories.includes(item.category) ||
       (item.subtype ? opts.repeat.subtypes.includes(item.subtype) : false))
       ? opts.repeat.times
       : 1;
   for (let rep = 1; rep <= reps; rep++) {
    const rowId = reps > 1 ? `${item.id} (${rep}/${reps})` : item.id;
    const stimulus: Stimulus = {
      kind: item.kind ?? "freeform",
      content: item.stimulus,
      occurredAt: new Date().toISOString(),
      meta: { goldId: item.id, category: item.category },
    };
    const buildOpts: { taskHint?: string; channel?: string } = {};
    if (TASK_HINT[item.category]) buildOpts.taskHint = TASK_HINT[item.category];
    if (opts.channel) buildOpts.channel = opts.channel;
    // gold_set は kind:"freeform"＋framer 未注入＝非フレーミング（M2 ベースラインと非回帰）。
    const req = await assembler.build(stimulus, buildOpts);
    const trace: GenTrace = {};

    let result: GenItemResult;
    try {
      const draft = await core.generate(req, trace);
      const anchors = draft.usedAnchors ?? [];
      const { motifs } = assembler.recordUsage(draft.publicText, anchors);

      if ((trace.guardViolations?.length ?? 0) > 0) verbatimViolations += 1;
      if (trace.withinBudget) withinBudgetCount += 1;
      maxFullWidth = Math.max(maxFullWidth, trace.publicTextFullWidth ?? 0);
      attemptsSum += trace.pass2Attempts ?? 0;
      for (const a of anchors) anchorDist[a] = (anchorDist[a] ?? 0) + 1;
      for (const m of motifs) motifCounts[m] = (motifCounts[m] ?? 0) + 1;

      result = {
        id: rowId,
        baseId: item.id,
        category: item.category,
        subtype: item.subtype ?? null,
        stimulus: item.stimulus,
        innerMonologue: draft.innerMonologue,
        intentSpec: trace.intentSpec ?? null,
        publicText: draft.publicText,
        publicTextFullWidth: trace.publicTextFullWidth ?? null,
        withinBudget: trace.withinBudget ?? null,
        usedAnchors: anchors,
        usedMotifs: motifs,
        zeroHit: trace.zeroHit ?? null,
        foreignTerms: trace.foreignTerms ?? [],
        pass2Attempts: trace.pass2Attempts ?? null,
        guardViolations: trace.guardViolations ?? [],
        guardExhausted: trace.guardExhausted ?? false,
        modernTermsInOutput: detectModernTerms(draft.publicText),
        citations: draft.citations ?? [],
        usage: trace.usage ?? null,
      };
    } catch (err) {
      result = { id: rowId, baseId: item.id, category: item.category, subtype: item.subtype ?? null, stimulus: item.stimulus, error: (err as Error).message };
    }
    results.push(result);
    onItem?.(result);
   }
  }

  const generated = results.filter((r) => !r.error).length;
  const summary: GenSummary = {
    persona: PERSONA_ID,
    mode: config.generation.mode,
    llm: live ? "live" : "mock",
    model: config.models.generation.model,
    channel: ch.channel,
    maxChars: ch.maxChars,
    total: results.length, // 反復生成を含む行数（generated と整合）
    generated,
    distinctiveVerbatimViolations: verbatimViolations,
    lengthFit: `${withinBudgetCount}/${generated}`,
    withinBudgetCount,
    maxFullWidth,
    churnAvg: generated > 0 ? Number((attemptsSum / generated).toFixed(2)) : 0,
    anchorDistribution: anchorDist,
    motifCounts,
  };

  return { summary, results, live };
}
