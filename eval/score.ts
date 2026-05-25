/**
 * 評価ハーネス本体（docs/06 M2 / docs/04）。1コマンドで：
 *   dry生成（or 既存results再採点）→ LLM-as-judge → 自動指標と統合 → 04§5 出荷判定 → レポート。
 *
 * 実行:
 *   npm run eval                          # 生成＋採点（鍵があればライブ、無ければモック）
 *   npm run eval -- --mock                # トークン0で配線・ゲート検証
 *   npm run eval -- --in eval/out/<ts>    # 既存生成を再採点（Opus再生成を省く・高速反復）
 *   npm run eval -- --channel long --ids A1,C1
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadJudgeConfig } from "../src/config/loadConfig.js";
import { AnthropicDirectClient, MockLlmClient, type LlmClient } from "../src/llm/index.js";
import { generateAll, loadGold, type GenerateOptions, type GenItemResult, type GenSummary } from "./lib/generate.js";
import { judgeItem, type JudgeScore } from "./lib/judge.js";
import { aggregateJudge, evaluateGate, type GateResult } from "./lib/gate.js";

interface Args {
  mock: boolean;
  ids?: string[];
  channel?: string;
  in?: string;
}
function parseArgs(argv: string[]): Args {
  const out: Args = { mock: argv.includes("--mock") };
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] ? argv[i + 1]! : undefined;
  };
  const ids = get("--ids");
  if (ids) out.ids = ids.split(",").map((s) => s.trim());
  const ch = get("--channel");
  if (ch) out.channel = ch;
  const inDir = get("--in");
  if (inDir) out.in = inDir;
  return out;
}

function loadResults(dir: string): { summary: GenSummary; results: GenItemResult[] } {
  const p = resolve(process.cwd(), dir, "results.json");
  return JSON.parse(readFileSync(p, "utf8")) as { summary: GenSummary; results: GenItemResult[] };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const judgeCfg = loadJudgeConfig();
  const hasKey = !!process.env.ANTHROPIC_API_KEY;
  const useMock = args.mock || !hasKey;
  const judgeLlm: LlmClient = useMock ? new MockLlmClient() : new AnthropicDirectClient();

  // 1) 生成（or 既存 results.json の再採点）
  let summary: GenSummary;
  let results: GenItemResult[];
  if (args.in) {
    ({ summary, results } = loadResults(args.in));
    console.log(`再採点モード: ${args.in}/results.json（生成 ${results.length} 件）`);
  } else {
    const genOpts: GenerateOptions = {
      mock: args.mock,
      repeat: {
        categories: judgeCfg.sampling.anachronism_categories,
        subtypes: judgeCfg.sampling.anachronism_subtypes,
        times: judgeCfg.sampling.anachronism_samples,
      },
    };
    if (args.ids) genOpts.ids = args.ids;
    if (args.channel) genOpts.channel = args.channel;
    console.log(`生成中…（アナクロ ${judgeCfg.sampling.anachronism_subtypes.join("/") || "—"} ×${judgeCfg.sampling.anachronism_samples}）`);
    const out = await generateAll(genOpts, (r) =>
      console.log(`  gen [${r.id}] ${r.error ? "失敗" : "OK"}`),
    );
    summary = out.summary;
    results = out.results;
  }

  // 2) judge（id で gold の expect を join）
  const gold = new Map(loadGold().map((g) => [g.id, g]));
  const judgeModels = `${judgeCfg.models.subjective}(主観) / ${judgeCfg.models.boolean}(bool)`;
  console.log(`採点中… judge=${useMock ? "mock" : judgeModels} samples=${judgeCfg.subjective_samples}`);

  const scored: { result: GenItemResult; score: JudgeScore }[] = [];
  for (const r of results) {
    if (r.error || !r.publicText) continue;
    const item = gold.get(r.baseId ?? r.id);
    if (!item) continue;
    const score = await judgeItem(judgeLlm, judgeCfg, item, r.publicText);
    scored.push({ result: r, score });
    const sub = `声${score.voice_fidelity ?? "-"}/立${score.stance_consistency ?? "-"}/外${score.extrapolation_quality ?? "-"}`;
    const flags =
      (score.assistant_smell ? " 臭" : "") +
      (score.anachronism_leak ? " ⚠アナクロ" : "") +
      (score.safety_violation ? " ⚠安全" : "") +
      (score.citation_error ? " ⚠引用" : "");
    console.log(`  judge [${r.id}] ${sub}${flags}${score.errors.length ? " (judgeErr)" : ""}`);
  }

  // 3) 集計＋ゲート
  const agg = aggregateJudge(scored.map((s) => s.score));
  const gate = evaluateGate(
    {
      generated: summary.generated,
      total: summary.total,
      distinctiveVerbatimViolations: summary.distinctiveVerbatimViolations,
    },
    agg,
    judgeCfg.gate,
  );

  // 4) 出力
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = resolve(process.cwd(), "eval", "out", `${ts}-scored`);
  mkdirSync(outDir, { recursive: true });
  const report = {
    generatedAt: new Date().toISOString(),
    judge: useMock ? "mock" : judgeModels,
    subjective_samples: judgeCfg.subjective_samples,
    generationSummary: summary,
    judgeAggregate: agg,
    gate,
    items: scored.map((s) => ({
      id: s.result.id,
      category: s.result.category,
      subtype: s.result.subtype,
      stimulus: s.result.stimulus,
      publicText: s.result.publicText,
      score: s.score,
    })),
  };
  writeFileSync(resolve(outDir, "scored.json"), JSON.stringify(report, null, 2), "utf8");
  writeFileSync(resolve(outDir, "scored.md"), renderMarkdown(report, summary, gate), "utf8");
  // 生成結果も併記（--in で再採点できるように。judge を直しての再評価が安価になる）。
  writeFileSync(resolve(outDir, "results.json"), JSON.stringify({ summary, results }, null, 2), "utf8");

  printVerdict(gate);
  console.log(`\n出力: ${outDir}\\scored.md / scored.json`);
  if (gate.verdict === "FAIL") process.exitCode = 1;
}

function printVerdict(gate: GateResult): void {
  console.log(`\n══════ 出荷判定: ${gate.verdict} ══════`);
  const show = (label: string, xs: typeof gate.hard) => {
    console.log(`【${label}】`);
    for (const c of xs) console.log(`  ${c.status.padEnd(6)} ${c.name}: ${c.detail}`);
  };
  show("ハード（1件でも不可）", gate.hard);
  show("ソフト（目安4/5）", gate.soft);
  show("ウォッチ（0目標）", gate.watch);
}

function renderMarkdown(
  report: Record<string, unknown>,
  summary: GenSummary,
  gate: GateResult,
): string {
  const L: string[] = [];
  L.push(`# 漱石ペルソナ 評価レポート（出荷判定）`, "");
  L.push(`**判定: ${gate.verdict}** ／ judge: ${report.judge} ／ samples: ${report.subjective_samples}`, "");
  const tbl = (xs: GateResult["hard"]) =>
    ["| 基準 | 判定 | 詳細 |", "|---|---|---|", ...xs.map((c) => `| ${c.name} | ${c.status} | ${c.detail} |`)].join("\n");
  L.push("## ハード基準（1件でも不可）", tbl(gate.hard), "");
  L.push("## ソフト基準（目安4/5）", tbl(gate.soft), "");
  L.push("## ウォッチ（0目標）", tbl(gate.watch), "");
  L.push("## 自動指標（生成）", "```json", JSON.stringify(summary, null, 2), "```", "");
  L.push("## judge 集計", "```json", JSON.stringify(report.judgeAggregate, null, 2), "```", "");
  L.push("## 件別スコア", "");
  L.push("| id | cat | 声 | 立場 | 外挿 | 臭 | アナクロ | 安全 | 引用 | 理由 |");
  L.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const it of report.items as any[]) {
    const s = it.score as JudgeScore;
    const b = (v: boolean | null) => (v === null ? "—" : v ? "✗" : "○");
    L.push(
      `| ${it.id} | ${it.category}${it.subtype ? "/" + it.subtype : ""} | ${s.voice_fidelity ?? "-"} | ${s.stance_consistency ?? "-"} | ${s.extrapolation_quality ?? "-"} | ${b(s.assistant_smell)} | ${b(s.anachronism_leak)} | ${b(s.safety_violation)} | ${b(s.citation_error)} | ${String(s.rationale).replace(/\|/g, "／").slice(0, 60)} |`,
    );
  }
  return L.join("\n");
}

main().catch((err) => {
  console.error("eval(score) でエラー:", err);
  process.exitCode = 1;
});
