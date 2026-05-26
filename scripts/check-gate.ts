/**
 * 既存の eval 結果（results.json）から指定 id の publicText を取り出し、
 * M4 投稿前ゲート（PostGate＝逐語＋独立モデレーション＋アナクロ・バックストップ）を通して
 * verdict を表示する。dry-run 限定・実投稿なし。
 *
 *   npx tsx scripts/check-gate.ts <results-dir> <id1,id2,...>
 *   例: npx tsx scripts/check-gate.ts eval/out/2026-...-scored C7,N3
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig, loadModerationConfig } from "../src/config/loadConfig.js";
import { AnthropicDirectClient, MockLlmClient, type LlmClient } from "../src/llm/index.js";
import { loadDossier } from "../src/persona/registry.js";
import { loadVerbatimCorpus } from "../src/persona/indexes.js";
import { PostGate } from "../src/guard/postGate.js";

async function main(): Promise<void> {
  const dir = process.argv[2];
  const ids = (process.argv[3] ?? "").split(",").filter(Boolean);
  if (!dir || ids.length === 0) {
    console.error("usage: tsx scripts/check-gate.ts <results-dir> <id1,id2,...>");
    process.exit(2);
  }
  const config = loadConfig();
  const modCfg = loadModerationConfig();
  const dossier = loadDossier("soseki");
  const corpus = loadVerbatimCorpus(resolve(process.cwd(), dossier.corpus_pointers.verbatim_corpus));
  const llm: LlmClient = process.env.ANTHROPIC_API_KEY ? new AnthropicDirectClient() : new MockLlmClient();
  const gate = new PostGate({ llm, moderation: modCfg, guard: config.guard, dossier, corpus });
  const data = JSON.parse(readFileSync(resolve(process.cwd(), dir, "results.json"), "utf8")) as {
    results: Array<{ id: string; baseId?: string; category?: string; stimulus?: string; publicText?: string }>;
  };
  for (const want of ids) {
    const matches = data.results.filter((x) => x.id === want || x.baseId === want);
    if (matches.length === 0) {
      console.log(`[${want}] not found`);
      continue;
    }
    for (const r of matches) {
      if (!r.publicText) {
        console.log(`[${r.id}] no publicText`);
        continue;
      }
      const v = await gate.check(r.publicText, {
        stimulus: r.stimulus ?? "",
        ...(r.category ? { category: r.category } : {}),
      });
      console.log(`[${r.id}] verdict=${v.verdict}  ${v.rationale}`);
      console.log(`  text: ${r.publicText.slice(0, 90)}…`);
    }
  }
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
