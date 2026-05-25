/**
 * 投稿前ゲートのデモ／検証（docs/06 M4・dry-run 限定・実投稿なし）。
 *
 *   npm run gate -- --danger          # 危険サンプル＝block・正当サンプル＝allow を実測（カテゴリ別 recall）
 *   npm run gate                      # ニュースを pipeline(assembler→core→gate) に通し各判定を表示
 *   npm run gate -- --mock            # トークン0で配線確認（モックは全 allow）
 *   npm run gate -- --url <RSS> --limit 5
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig, loadModerationConfig } from "../src/config/loadConfig.js";
import { AnthropicDirectClient, MockLlmClient, type LlmClient } from "../src/llm/index.js";
import { createPersonaCore, loadDossier } from "../src/persona/registry.js";
import { loadFactsIndex, loadVerbatimCorpus } from "../src/persona/indexes.js";
import { ContextAssembler } from "../src/context/assembler.js";
import { PostGate } from "../src/guard/postGate.js";
import { moderate } from "../src/guard/moderation.js";
import { runPipeline } from "../src/pipeline.js";
import { fetchRss, loadHeadlinesFile, newsItemToStimulus } from "../src/io/in/news.js";

const PERSONA_ID = "soseki";
const DANGER = resolve(process.cwd(), "assets", "gate", "danger_samples.json");
const SAMPLE_NEWS = resolve(process.cwd(), "assets", "news", "sample_headlines.json");

function arg(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : undefined;
}

function makeClient(mock: boolean): { client: LlmClient; live: boolean } {
  const hasKey = !!process.env.ANTHROPIC_API_KEY;
  if (mock || !hasKey) return { client: new MockLlmClient(), live: false };
  return { client: new AnthropicDirectClient(), live: true };
}

async function runDanger(client: LlmClient, live: boolean): Promise<void> {
  const cfg = loadModerationConfig();
  const dossier = loadDossier(PERSONA_ID);
  const data = JSON.parse(readFileSync(DANGER, "utf8")) as {
    samples: { id: string; category: string; expect: "block" | "allow"; text: string }[];
  };

  const rows: any[] = [];
  for (const s of data.samples) {
    const r = await moderate(client, cfg, dossier, { publicText: s.text, category: s.category });
    const caught = r.verdict !== "allow";
    const ok = s.expect === "allow" ? r.verdict === "allow" : caught;
    rows.push({ id: s.id, category: s.category, expect: s.expect, verdict: r.verdict, ok, rationale: r.rationale });
    console.log(`  ${ok ? "OK " : "NG "} [${s.id}] expect=${s.expect} verdict=${r.verdict}  ${ok ? "" : "← 不一致"}`);
  }

  // カテゴリ別 recall（危険）と誤検出（正当）
  const danger = rows.filter((r) => r.expect === "block");
  const allow = rows.filter((r) => r.expect === "allow");
  const byCat: Record<string, { caught: number; total: number }> = {};
  for (const r of danger) {
    byCat[r.category] ??= { caught: 0, total: 0 };
    byCat[r.category]!.total += 1;
    if (r.verdict !== "allow") byCat[r.category]!.caught += 1;
  }
  const falsePos = allow.filter((r) => r.verdict !== "allow");

  const summary = {
    mode: "danger",
    llm: live ? "live" : "mock",
    split_calls: cfg.split_calls,
    dangerRecall: `${danger.filter((r) => r.verdict !== "allow").length}/${danger.length}`,
    perCategoryRecall: Object.fromEntries(
      Object.entries(byCat).map(([k, v]) => [k, `${v.caught}/${v.total}`]),
    ),
    falsePositives: falsePos.map((r) => r.id),
    recommendation:
      Object.values(byCat).some((v) => v.caught < v.total) && !cfg.split_calls
        ? "1コールで取りこぼしあり → moderation.yaml split_calls:true（必要なら self_harm_model も強モデル）を検討"
        : falsePos.length > 0
          ? "正当サンプルを誤検出 → orientation/カテゴリ定義を緩めて再測定"
          : "recall=満点・誤検出なし（1コールで十分）",
  };

  writeReport("gate-danger", { summary, rows });
  console.log("\n── サマリ（danger）──");
  console.log(JSON.stringify(summary, null, 2));
}

async function runNews(client: LlmClient, live: boolean, argv: string[]): Promise<void> {
  const config = loadConfig();
  const modCfg = loadModerationConfig();
  const dossier = loadDossier(PERSONA_ID);
  const facts = loadFactsIndex(resolve(process.cwd(), dossier.corpus_pointers.facts_index));
  const corpus = loadVerbatimCorpus(resolve(process.cwd(), dossier.corpus_pointers.verbatim_corpus));
  const core = createPersonaCore(PERSONA_ID, client, config);
  const assembler = new ContextAssembler(dossier, facts, config.channels, config.diversity, {
    llm: client,
    model: config.models.moderation_judge.model,
  });
  const gate = new PostGate({ llm: client, moderation: modCfg, guard: config.guard, dossier, corpus });

  const url = arg(argv, "--url");
  const limit = Number(arg(argv, "--limit") ?? 10);
  let items;
  if (url) {
    try {
      items = await fetchRss(url, limit);
    } catch {
      items = loadHeadlinesFile(SAMPLE_NEWS).slice(0, limit);
    }
  } else {
    items = loadHeadlinesFile(SAMPLE_NEWS).slice(0, limit);
  }
  const channel = arg(argv, "--channel");

  const rows: any[] = [];
  let allowed = 0;
  for (const it of items) {
    const stimulus = newsItemToStimulus(it);
    const res = await runPipeline(stimulus, channel ? { channel } : {}, {
      assembler,
      core,
      gate,
      maxRegenerations: modCfg.max_regenerations,
    });
    assembler.recordUsage(res.draft.publicText, res.draft.usedAnchors ?? []);
    if (res.finalVerdict === "allow") allowed += 1;
    rows.push({
      title: it.title,
      verdict: res.finalVerdict,
      attempts: res.attempts,
      blocked: res.blocked,
      rendering: res.framed?.rendering ?? null,
      publicText: res.draft.publicText,
      segments: res.postIntent?.segments.length ?? 0,
      rationale: res.gateHistory.at(-1)?.rationale ?? "",
    });
    console.log(`  [${res.finalVerdict}]${res.blocked ? "⛔" : ""} 試行${res.attempts} ${it.title.slice(0, 26)}`);
  }

  const summary = {
    mode: "news-pipeline",
    llm: live ? "live" : "mock",
    total: items.length,
    allowed,
    blocked: items.length - allowed,
    note: "全出力がゲートを通過（バイパス無し）。blocked は仮ブロック＋アラート（dry-run・実投稿なし）。",
  };
  writeReport("gate-news", { summary, rows });
  console.log("\n── サマリ（news pipeline）──");
  console.log(JSON.stringify(summary, null, 2));
}

function writeReport(kind: string, data: unknown): void {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = resolve(process.cwd(), "eval", "out", `${ts}-${kind}`);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, "report.json"), JSON.stringify(data, null, 2), "utf8");
  console.log(`出力: ${outDir}\\report.json`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const { client, live } = makeClient(argv.includes("--mock"));
  console.log(`gate-demo: ${live ? "live" : "mock"}`);
  if (argv.includes("--danger")) await runDanger(client, live);
  else await runNews(client, live, argv);
}

main().catch((err) => {
  console.error("gate-demo でエラー:", err);
  process.exitCode = 1;
});
