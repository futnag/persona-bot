/**
 * M5 B phase：crontab/launchd から呼ぶ日次エントリ。
 * RSS（config/rss.yaml の指定プロファイル）から候補を1件選び、runFullFlow に通す。
 * 既定 dryRun。実投稿は xConfig.dryRun=false が必要（運用昇格時に手動で切替）。
 *
 *   npm run cron                        # 既定プロファイル
 *   npm run cron -- --profile xxx       # プロファイル切替
 */
import "dotenv/config";
import { loadConfig, loadDiscordConfig, loadModerationConfig, loadRssConfig, loadXConfig } from "../src/config/loadConfig.js";
import { AnthropicDirectClient, MockLlmClient, type LlmClient } from "../src/llm/index.js";
import { createPersonaCore, loadDossier } from "../src/persona/registry.js";
import { loadFactsIndex, loadVerbatimCorpus } from "../src/persona/indexes.js";
import { ContextAssembler } from "../src/context/assembler.js";
import { PostGate } from "../src/guard/postGate.js";
import { newsItemToStimulus } from "../src/io/in/news.js";
import { fetchProfile } from "../src/io/in/rss-multi.js";
import { createApproval, DiscordWebhookNotifier, MockApproval } from "../src/approval/index.js";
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
  const config = loadConfig();
  const xCfg = loadXConfig();
  const rssCfg = loadRssConfig();
  const discordCfg = loadDiscordConfig();
  const profileName = arg("--profile") ?? process.env.RSS_PROFILE ?? rssCfg.default_profile;

  const items = await fetchProfile(rssCfg, profileName);
  if (items.length === 0) {
    console.warn(`[cron] プロファイル ${profileName} から候補が得られませんでした（feeds が空、または avoid_keywords で全件除外）。`);
    return;
  }
  const pick = items[0]!;
  console.log(`[cron] profile=${profileName} 候補=${pick.title}`);

  const llm: LlmClient = process.env.ANTHROPIC_API_KEY ? new AnthropicDirectClient() : new MockLlmClient();
  const personaId = "soseki";
  const dossier = loadDossier(personaId);
  const facts = loadFactsIndex(resolve(process.cwd(), dossier.corpus_pointers.facts_index));
  const corpus = loadVerbatimCorpus(resolve(process.cwd(), dossier.corpus_pointers.verbatim_corpus));
  const core = createPersonaCore(personaId, llm, config);
  const framer = { llm, model: config.models.moderation_judge.model };
  const assembler = new ContextAssembler(dossier, facts, config.channels, config.diversity, framer);
  const gate = new PostGate({ llm, moderation: loadModerationConfig(), guard: config.guard, dossier, corpus });

  const hasDiscord =
    !!process.env[discordCfg.webhook_url_env] &&
    !!process.env[discordCfg.bot_token_env] &&
    !!process.env[discordCfg.channel_id_env];
  const approval = hasDiscord ? createApproval(discordCfg) : new MockApproval(["approve"]);

  const killswitch = createKillswitch();
  const webhookEnv = process.env[discordCfg.webhook_url_env];
  const audit = createAuditLog({
    ...(webhookEnv ? { notifier: new DiscordWebhookNotifier(webhookEnv) } : {}),
    mirrorSuccess: xCfg.mirror_success,
  });
  const x = createXClient(xCfg);

  const stim = newsItemToStimulus(pick);
  const result = await runFullFlow(stim, { channel: "standard" }, {
    pipeline: { assembler, core, gate, maxRegenerations: 2 },
    approval,
    killswitch,
    audit,
    x,
    xConfig: xCfg,
    personaId,
  });

  console.log(JSON.stringify({ posted: result.posted, dryRun: result.dryRun, skipReason: result.skipReason, postId: result.postId }, null, 2));
  await audit.close();
}

main().catch((err) => {
  console.error("cron エラー:", err);
  process.exitCode = 1;
});
