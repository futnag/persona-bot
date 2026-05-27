/**
 * 修辞構造の鋳型化対策の検証（dry-run・実投稿なし）。
 * 同一の assembler/core で 3 つの -ism 刺激 → 3 つの具体題 を連続生成し、
 *  - 開き30字／閉じ30字 を抽出
 *  - 直近の structuralAvoidance（-ism 時のみ発動）を表示
 *  - フレーズの再使用回数を集計
 * を出力する。実行：npx tsx scripts/structure-demo.ts [--mock-llm]
 */
import "dotenv/config";
import { loadConfig } from "../src/config/loadConfig.js";
import { AnthropicDirectClient, MockLlmClient, type LlmClient } from "../src/llm/index.js";
import { createPersonaCore, loadDossier } from "../src/persona/registry.js";
import { loadFactsIndex } from "../src/persona/indexes.js";
import { ContextAssembler } from "../src/context/assembler.js";
import { manualStimulus } from "../src/io/in/manual.js";
import type { GenTrace } from "../src/types.js";
import { resolve } from "node:path";

const ISMS = ["資本主義についてどう思われますか。", "共産主義についてどう思われますか。", "浪漫主義についてどう思われますか。"];
const CONCRETES = ["我が家の猫の話を聞かせてください。", "銀座の人混みについてどう思われますか。", "新しい図書館が建つそうですが。"];

async function main(): Promise<void> {
  const forceMock = process.argv.includes("--mock-llm");
  const llm: LlmClient = !forceMock && process.env.ANTHROPIC_API_KEY ? new AnthropicDirectClient() : new MockLlmClient();
  console.log(`[structure-demo] llm=${llm instanceof AnthropicDirectClient ? "live" : "mock"}`);
  const config = loadConfig();
  const personaId = "soseki";
  const dossier = loadDossier(personaId);
  const facts = loadFactsIndex(resolve(process.cwd(), dossier.corpus_pointers.facts_index));
  const core = createPersonaCore(personaId, llm, config);
  const framer = { llm, model: config.models.moderation_judge.model };
  const assembler = new ContextAssembler(dossier, facts, config.channels, config.diversity, framer);
  // PostGate は使わない（生成のみ検査）。逐語検査は core 内部で走る。

  async function run(label: string, prompts: string[]): Promise<{ id: string; opening: string; closing: string; text: string; sa?: unknown }[]> {
    const rows: { id: string; opening: string; closing: string; text: string; sa?: unknown }[] = [];
    for (let i = 0; i < prompts.length; i++) {
      const stim = manualStimulus(prompts[i]!, { kind: "freeform" });
      const req = await assembler.build(stim, { channel: "standard" });
      const trace: GenTrace = {};
      const draft = await core.generate(req, trace);
      assembler.recordUsage(draft.publicText, draft.usedAnchors ?? []);
      const compact = draft.publicText.replace(/\s+/g, "");
      const id = `${label}${i + 1}`;
      const opening = compact.slice(0, dossier.diversity.opening_chars);
      const closing = compact.length > dossier.diversity.closing_chars ? compact.slice(-dossier.diversity.closing_chars) : compact;
      rows.push({ id, opening, closing, text: draft.publicText, sa: req.structuralAvoidance });
      console.log(`\n[${id}] (${draft.publicText.length}字)  prompt=${prompts[i]}`);
      if (req.structuralAvoidance) {
        console.log(`  structuralAvoidance:`);
        console.log(`    avoidPhrases: ${req.structuralAvoidance.avoidPhrases.join("、") || "—"}`);
        console.log(`    recentOpenings: ${req.structuralAvoidance.recentOpenings.length}件`);
      } else {
        console.log("  structuralAvoidance: (なし)");
      }
      console.log(`  open30: ${opening}`);
      console.log(`  clos30: …${closing}`);
      console.log(`  text  : ${draft.publicText}`);
    }
    return rows;
  }

  console.log("=== 1) -ism 連投（structuralAvoidance が 2 件目以降に発動） ===");
  const ismRows = await run("ism", ISMS);

  console.log("\n=== 2) 具体題 連投（structuralAvoidance は発動しない＝自由度維持） ===");
  const conRows = await run("con", CONCRETES);

  console.log("\n=== サマリ ===");
  console.log("ism opens:", ismRows.map((r) => r.opening));
  console.log("ism closes:", ismRows.map((r) => r.closing));
  console.log("con opens:", conRows.map((r) => r.opening));
  console.log("con closes:", conRows.map((r) => r.closing));
}

main().catch((e) => {
  console.error("structure-demo エラー:", e);
  process.exitCode = 1;
});
