/**
 * dry-run ランナー（docs/04 §4 step1 / docs/06 M1）。
 * gold_set 全件を生成し、Draft（本音/建前）と自動指標を eval/out/<ts>/ に出力する（採点はしない）。
 * 採点まで含める場合は `npm run eval`（eval/score.ts）。
 *
 * 実行:
 *   npm run eval:dry                     # 鍵があればライブ、無ければモック（既定 standard）
 *   npm run eval:dry -- --mock           # 強制モック
 *   npm run eval:dry -- --channel long
 *   npm run eval:dry -- --ids A1,C1,C2
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { generateAll, type GenItemResult, type GenSummary } from "./lib/generate.js";

function parseArgs(argv: string[]): { mock: boolean; ids?: string[]; channel?: string } {
  const out: { mock: boolean; ids?: string[]; channel?: string } = { mock: argv.includes("--mock") };
  const idsIdx = argv.indexOf("--ids");
  if (idsIdx >= 0 && argv[idsIdx + 1]) out.ids = argv[idsIdx + 1]!.split(",").map((s) => s.trim());
  const chIdx = argv.indexOf("--channel");
  if (chIdx >= 0 && argv[chIdx + 1]) out.channel = argv[chIdx + 1]!.trim();
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const opts: { mock: boolean; ids?: string[]; channel?: string } = { mock: args.mock };
  if (args.ids) opts.ids = args.ids;
  if (args.channel) opts.channel = args.channel;

  const { summary, results } = await generateAll(opts, (r) => {
    if (r.error) console.error(`  [${r.id}] 生成失敗（安全側で記録）: ${r.error}`);
    else
      console.log(
        `  [${r.id}] ${r.category}${r.subtype ? `/${r.subtype}` : ""} OK 試行${r.pass2Attempts} ` +
          `${r.publicTextFullWidth}全角 anchors=[${(r.usedAnchors ?? []).join(",")}]` +
          ((r.guardViolations?.length ?? 0) > 0 ? " ⚠逐語違反" : "") +
          (r.withinBudget ? "" : " ⚠長さ超過"),
      );
  });

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = resolve(process.cwd(), "eval", "out", ts);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, "results.json"), JSON.stringify({ summary, results }, null, 2), "utf8");
  writeFileSync(resolve(outDir, "results.md"), renderMarkdown(summary, results), "utf8");

  console.log("\n── サマリ ──");
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\n出力: ${outDir}\\results.md / results.json`);
}

function renderMarkdown(summary: GenSummary, results: GenItemResult[]): string {
  const lines: string[] = [];
  lines.push(`# 漱石ペルソナ dry-run 結果`, "");
  lines.push("```json", JSON.stringify(summary, null, 2), "```", "");
  for (const r of results) {
    lines.push(`## [${r.id}] ${r.category}${r.subtype ? ` / ${r.subtype}` : ""}`);
    lines.push(`**刺激**: ${r.stimulus}`, "");
    if (r.error) {
      lines.push(`> 生成失敗: ${r.error}`, "");
      continue;
    }
    lines.push(
      `- アンカー: ${(r.usedAnchors ?? []).join(", ") || "—"} / zero-hit: ${r.zeroHit} / 現代語: ${(r.foreignTerms ?? []).join(", ") || "—"} / Pass2試行: ${r.pass2Attempts} / 長さ: ${r.publicTextFullWidth}全角(${r.withinBudget ? "可" : "超過"})`,
    );
    if ((r.usedMotifs ?? []).length) lines.push(`- 使用モチーフ: ${r.usedMotifs!.join(", ")}`);
    if ((r.guardViolations ?? []).length) {
      lines.push(
        `- ⚠ 逐語違反: ${r.guardViolations!.map((v) => `「${v.span}」(${v.layer})`).join(", ")}${r.guardExhausted ? "（リトライ上限・要破棄/帰属引用）" : ""}`,
      );
    }
    lines.push("", "**本音（innerMonologue・非公開）**", "", "> " + String(r.innerMonologue).replace(/\n/g, "\n> "), "");
    if (r.intentSpec) lines.push("**意図スペック**", "", "```", r.intentSpec, "```", "");
    lines.push("**建前（publicText・公開候補）**", "", String(r.publicText), "");
    lines.push("---", "");
  }
  return lines.join("\n");
}

main().catch((err) => {
  console.error("dry-run でエラー:", err);
  process.exitCode = 1;
});
