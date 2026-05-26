/**
 * M5 A phase：手動投入で一気通貫（生成→ゲート→承認→killswitch→X 投稿→監査）。
 * 既定 dryRun（MockXClient）。実投稿は --post かつ env 揃いの時のみ（初回投稿の儀はユーザー同伴）。
 *
 *   npm run post:manual -- --news "..." [--source "..."]                  # 承認は Discord（env 必須）
 *   npm run post:manual -- --news "..." --mock-approval approve            # 承認をモック
 *   npm run post:manual -- --news "..." --mock-approval kill                # killswitch をユーザー意思で ON
 *   npm run post:manual -- --news "..." --post                              # 実投稿（xConfig.dryRun=false 必要）
 */
import "dotenv/config";
import { loadConfig, loadDiscordConfig, loadXConfig } from "../src/config/loadConfig.js";
import { AnthropicDirectClient, MockLlmClient, type LlmClient } from "../src/llm/index.js";
import { createPersonaCore, loadDossier } from "../src/persona/registry.js";
import { loadFactsIndex, loadVerbatimCorpus } from "../src/persona/indexes.js";
import { ContextAssembler } from "../src/context/assembler.js";
import { PostGate } from "../src/guard/postGate.js";
import { manualStimulus } from "../src/io/in/manual.js";
import { createApproval, MockApproval, DiscordWebhookNotifier, type ApprovalVerdict } from "../src/approval/index.js";
import { createKillswitch } from "../src/safety/killswitch/index.js";
import { createAuditLog } from "../src/store/audit/index.js";
import { createXClient } from "../src/io/out/x/index.js";
import { runFullFlow } from "../src/pipeline.js";
import { resolve } from "node:path";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : undefined;
}

async function main(): Promise<void> {
  const news = arg("--news");
  if (!news) {
    console.error("usage: npm run post:manual -- --news \"見出し or 本文\" [--source URL] [--mock-approval approve|reject|kill|timeout] [--post]");
    process.exit(2);
  }
  const source = arg("--source");
  const mockApproval = arg("--mock-approval") as ApprovalVerdict | undefined;
  const forcePost = process.argv.includes("--post");

  const config = loadConfig();
  const xCfg = loadXConfig();
  if (forcePost) xCfg.dryRun = false;

  // LLM（生成・framer・モデレーション）。--mock-llm でモック強制（e2e 配線確認用）。
  const forceMockLlm = process.argv.includes("--mock-llm");
  const llm: LlmClient = !forceMockLlm && process.env.ANTHROPIC_API_KEY ? new AnthropicDirectClient() : new MockLlmClient();
  const liveLlm = llm instanceof AnthropicDirectClient;
  const personaId = "soseki";
  const dossier = loadDossier(personaId);
  const facts = loadFactsIndex(resolve(process.cwd(), dossier.corpus_pointers.facts_index));
  const corpus = loadVerbatimCorpus(resolve(process.cwd(), dossier.corpus_pointers.verbatim_corpus));
  const core = createPersonaCore(personaId, llm, config);
  const framer = { llm, model: config.models.moderation_judge.model };
  const assembler = new ContextAssembler(dossier, facts, config.channels, config.diversity, framer);
  const gate = new PostGate({ llm, moderation: (await import("../src/config/loadConfig.js")).loadModerationConfig(), guard: config.guard, dossier, corpus });

  // 承認：明示 --mock-approval、または DISCORD env が無ければ Mock（approve 既定）
  const hasDiscord = !!process.env[loadDiscordConfig().webhook_url_env] && !!process.env[loadDiscordConfig().bot_token_env] && !!process.env[loadDiscordConfig().channel_id_env];
  const approval = mockApproval
    ? new MockApproval([mockApproval])
    : hasDiscord
    ? createApproval(loadDiscordConfig())
    : new MockApproval(["approve"]);

  // Killswitch（ファイル）
  const killswitch = createKillswitch();

  // Audit（SQLite + 任意 Discord ミラー）
  const webhookEnv = process.env[loadDiscordConfig().webhook_url_env];
  const audit = createAuditLog({
    ...(webhookEnv ? { notifier: new DiscordWebhookNotifier(webhookEnv) } : {}),
    mirrorSuccess: xCfg.mirror_success,
  });

  // X クライアント
  const x = createXClient(xCfg);

  const stimulusOpts: { kind: "news"; source?: string } = { kind: "news" };
  if (source) stimulusOpts.source = source;
  const stim = manualStimulus(news, stimulusOpts);

  console.log(
    `[post:manual] llm=${liveLlm ? "live" : "mock"} dryRun=${xCfg.dryRun} approval=${mockApproval ? "mock(" + mockApproval + ")" : hasDiscord ? "discord" : "mock(approve)"} ks=${(await killswitch.isEnabled()) ? "ON" : "off"}`,
  );

  const result = await runFullFlow(stim, { channel: "standard" }, {
    pipeline: { assembler, core, gate, maxRegenerations: 2 },
    approval,
    killswitch,
    audit,
    x,
    xConfig: xCfg,
    personaId,
  });

  console.log("\n── サマリ ──");
  console.log(JSON.stringify(
    {
      posted: result.posted,
      dryRun: result.dryRun,
      postId: result.postId,
      postIds: result.postIds,
      skipReason: result.skipReason,
      verdict: result.pipeline.finalVerdict,
      attempts: result.pipeline.attempts,
      length: result.pipeline.draft.publicText.length,
    },
    null,
    2,
  ));
  if (result.pipeline.draft.publicText) {
    console.log("\n── publicText ──");
    console.log(result.pipeline.draft.publicText);
  }
  await audit.close();
}

main().catch((err) => {
  console.error("post:manual エラー:", err);
  process.exitCode = 1;
});
