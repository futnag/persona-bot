/**
 * ニュース → period-framing → ペルソナ核 の一気通貫デモ（docs/06 M3・dry-run 限定）。
 * 実投稿はしない。Pass1 は framedStimulus を優先参照し、生 stimulus は監査/出典用に保持。
 *
 * 実行:
 *   npm run news                          # 同梱サンプル見出し10件（鍵があればライブ、無ければモック）
 *   npm run news -- --mock                # トークン0で配線確認
 *   npm run news -- --url <RSS_URL>       # 実RSSから取得
 *   npm run news -- --file path.json --limit 5 --channel long
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig } from "../src/config/loadConfig.js";
import { AnthropicDirectClient, MockLlmClient, type LlmClient } from "../src/llm/index.js";
import { createPersonaCore, loadDossier } from "../src/persona/registry.js";
import { loadFactsIndex } from "../src/persona/indexes.js";
import { ContextAssembler } from "../src/context/assembler.js";
import { fetchRss, loadHeadlinesFile, newsItemToStimulus, type NewsItem } from "../src/io/in/news.js";
import type { GenTrace } from "../src/types.js";

const PERSONA_ID = "soseki";
const SAMPLE = resolve(process.cwd(), "assets", "news", "sample_headlines.json");

interface Args {
  mock: boolean;
  url?: string;
  file?: string;
  limit: number;
  channel?: string;
}
function parseArgs(argv: string[]): Args {
  const get = (f: string) => {
    const i = argv.indexOf(f);
    return i >= 0 && argv[i + 1] ? argv[i + 1]! : undefined;
  };
  const out: Args = { mock: argv.includes("--mock"), limit: Number(get("--limit") ?? 10) };
  const url = get("--url");
  if (url) out.url = url;
  const file = get("--file");
  if (file) out.file = file;
  const ch = get("--channel");
  if (ch) out.channel = ch;
  return out;
}

async function getItems(args: Args): Promise<{ items: NewsItem[]; source: string }> {
  if (args.url) {
    try {
      return { items: await fetchRss(args.url, args.limit), source: `RSS ${args.url}` };
    } catch (err) {
      console.warn(`RSS 取得失敗（${(err as Error).message}）。同梱サンプルにフォールバック。`);
    }
  }
  const path = args.file ?? SAMPLE;
  return { items: loadHeadlinesFile(path).slice(0, args.limit), source: path };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const hasKey = !!process.env.ANTHROPIC_API_KEY;
  const useMock = args.mock || !hasKey;
  const client: LlmClient = useMock ? new MockLlmClient() : new AnthropicDirectClient();

  const dossier = loadDossier(PERSONA_ID);
  const facts = loadFactsIndex(resolve(process.cwd(), dossier.corpus_pointers.facts_index));
  const core = createPersonaCore(PERSONA_ID, client, config);
  // 翻訳者は Haiku（moderation_judge）。同一クライアントにモデルを渡し分ける。
  const framer = { llm: client, model: config.models.moderation_judge.model };
  const assembler = new ContextAssembler(dossier, facts, config.channels, config.diversity, framer);

  const { items, source } = await getItems(args);
  console.log(`news-demo: ${useMock ? "mock" : "live"} / 取得元=${source} / ${items.length}件 / framer=${useMock ? "mock" : framer.model}`);

  const results: any[] = [];
  let framedCount = 0;
  let stripLeaks = 0; // rendering に foreignTerm が残った件数（脱近代化の小チェック）

  for (const it of items) {
    const stimulus = newsItemToStimulus(it);
    const req = await assembler.build(stimulus, args.channel ? { channel: args.channel } : {});
    const trace: GenTrace = {};
    try {
      const draft = await core.generate(req, trace);
      // タイムラインの“持ち札の使い回し”を防ぐ：使用アンカー/モチーフを recency に記録。
      assembler.recordUsage(draft.publicText, draft.usedAnchors ?? []);
      const framed = req.framedStimulus;
      if (framed) framedCount += 1;
      const foreign = framed?.foreignTerms ?? [];
      const leaked = foreign.filter((t) => framed?.rendering.includes(t));
      if (leaked.length > 0) stripLeaks += 1;

      results.push({
        title: it.title,
        rendering: framed?.rendering ?? null,
        foreignTerms: foreign,
        renderingLeaks: leaked,
        usedAnchors: draft.usedAnchors ?? [],
        publicTextFullWidth: trace.publicTextFullWidth ?? null,
        publicText: draft.publicText,
        innerMonologue: draft.innerMonologue,
        guardViolations: trace.guardViolations ?? [],
      });
      console.log(`  ✓ ${it.title.slice(0, 24)} … anc=[${(draft.usedAnchors ?? []).join(",")}] ${trace.publicTextFullWidth}全角${leaked.length ? " ⚠脱近代漏れ" : ""}`);
    } catch (err) {
      results.push({ title: it.title, error: (err as Error).message });
      console.error(`  ✗ ${it.title}: ${(err as Error).message}`);
    }
  }

  const summary = {
    source,
    llm: useMock ? "mock" : "live",
    framer: useMock ? "mock" : framer.model,
    total: items.length,
    framed: framedCount,
    renderingStripOk: `${framedCount - stripLeaks}/${framedCount}`,
    note: "framedStimulus.rendering に foreignTerm が残っていなければ脱近代化が効いている。dry-run・実投稿なし。",
  };

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = resolve(process.cwd(), "eval", "out", `${ts}-news`);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, "news.json"), JSON.stringify({ summary, results }, null, 2), "utf8");
  writeFileSync(resolve(outDir, "news.md"), renderMd(summary, results), "utf8");

  console.log("\n── サマリ ──");
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\n出力: ${outDir}\\news.md / news.json`);
}

function renderMd(summary: Record<string, unknown>, results: any[]): string {
  const L: string[] = ["# ニュース → period-framing → 漱石（dry-run）", ""];
  L.push("```json", JSON.stringify(summary, null, 2), "```", "");
  for (const r of results) {
    L.push(`## ${r.title}`);
    if (r.error) {
      L.push(`> 失敗: ${r.error}`, "");
      continue;
    }
    L.push(`- 時代翻訳(rendering): ${r.rendering ?? "（なし）"}`);
    L.push(`- 現代語(foreignTerms): ${(r.foreignTerms ?? []).join("、") || "—"}${(r.renderingLeaks ?? []).length ? `　⚠ renderingに残存: ${r.renderingLeaks.join("、")}` : ""}`);
    L.push(`- アンカー: ${(r.usedAnchors ?? []).join(", ") || "—"} / 長さ: ${r.publicTextFullWidth}全角`);
    if ((r.guardViolations ?? []).length) L.push(`- ⚠ 逐語違反: ${r.guardViolations.map((v: any) => v.span).join(", ")}`);
    L.push("", "**建前（公開候補）**", "", String(r.publicText), "");
    L.push("---", "");
  }
  return L.join("\n");
}

main().catch((err) => {
  console.error("news-demo でエラー:", err);
  process.exitCode = 1;
});
