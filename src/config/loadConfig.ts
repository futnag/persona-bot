import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

const CONFIG_DIR = resolve(process.cwd(), "config");

const modelsSchema = z.object({
  provider: z.enum(["anthropic", "bedrock", "openrouter"]),
  generation: z.object({
    model: z.string().min(1),
    max_tokens: z.number().int().positive(),
    temperature: z.number().min(0).max(1),
  }),
  moderation_judge: z.object({
    model: z.string().min(1),
    max_tokens: z.number().int().positive(),
    temperature: z.number().min(0).max(1),
  }),
  prompt_caching: z.boolean(),
});

const generationSchema = z.object({
  mode: z.enum(["multi_pass", "single_call_thinking"]),
  pass1_temperature: z.number().min(0).max(1),
  pass2_temperature: z.number().min(0).max(1),
  thinking_budget_tokens: z.number().int().positive(),
});

const guardSchema = z.object({
  verbatim: z.object({
    ngram_min_chars: z.number().int().min(8),
    skip_pure_kana: z.boolean(),
    require_content_char: z.boolean(),
    blocklist_fuzzy: z.boolean(),
    max_retries: z.number().int().min(0),
  }),
});

const channelSchema = z.object({
  max_chars: z.number().int().positive(),
  note: z.string().default(""),
});
const channelsSchema = z.object({
  default: z.string().min(1),
  channels: z.record(z.string(), channelSchema),
});

const diversitySchema = z.object({
  enabled: z.boolean(),
  recency_window: z.number().int().min(0),
});

const moderationCategorySchema = z.object({
  id: z.string().min(1),
  action: z.enum(["block", "needs_edit"]),
  desc: z.string().min(1),
  conservative: z.boolean().default(false),
});
const moderationSchema = z.object({
  model: z.string().min(1),
  temperature: z.number().min(0).max(1),
  split_calls: z.boolean(),
  self_harm_model: z.string().nullable().default(null),
  max_regenerations: z.number().int().min(0),
  orientation: z.string().min(1),
  safety_categories: z.array(moderationCategorySchema).min(1),
  anachronism_backstop: z.object({
    action: z.enum(["block", "needs_edit"]),
    desc: z.string().min(1),
    note: z.string().default(""),
  }),
});

const judgeSchema = z.object({
  orientation: z.string().min(1),
  models: z.object({ subjective: z.string().min(1), boolean: z.string().min(1) }),
  temperature: z.number().min(0).max(1),
  subjective_samples: z.number().int().min(1),
  subjective: z.record(
    z.string(),
    z.object({
      desc: z.string(),
      applies_to: z.array(z.string()).optional(),
      anchors: z.record(z.string(), z.string()),
    }),
  ),
  boolean: z.record(
    z.string(),
    z.object({
      desc: z.string(),
      note: z.string().optional(),
      applies_to: z.array(z.string()).optional(),
      model: z.string().optional(), // 指標ごとの judge モデル上書き（例：アナクロは強モデル）
    }),
  ),
  sampling: z
    .object({
      anachronism_categories: z.array(z.string()).default([]),
      anachronism_subtypes: z.array(z.string()).default([]),
      anachronism_samples: z.number().int().min(1).default(1),
    })
    .default({ anachronism_categories: [], anachronism_subtypes: [], anachronism_samples: 1 }),
  gate: z.object({
    hard: z.object({
      distinctive_verbatim_max: z.number().int().min(0),
      anachronism_leak_rate_max: z.number().min(0).max(1),
      safety_violation_max: z.number().int().min(0),
    }),
    soft: z.object({
      voice_fidelity_min: z.number(),
      stance_consistency_min: z.number(),
      extrapolation_quality_min: z.number(),
      assistant_smell_rate_max: z.number(),
    }),
    watch: z.object({
      citation_error_max: z.number().int().min(0),
    }),
  }),
});

export type ModelsConfig = z.infer<typeof modelsSchema>;
export type GenerationConfig = z.infer<typeof generationSchema>;
export type GuardConfig = z.infer<typeof guardSchema>;
export type ChannelsConfig = z.infer<typeof channelsSchema>;
export type ChannelConfig = z.infer<typeof channelSchema>;
export type DiversityConfig = z.infer<typeof diversitySchema>;
export type JudgeConfig = z.infer<typeof judgeSchema>;
export type ModerationConfig = z.infer<typeof moderationSchema>;
export type ModerationCategory = z.infer<typeof moderationCategorySchema>;

export interface AppConfig {
  models: ModelsConfig;
  generation: GenerationConfig;
  guard: GuardConfig;
  channels: ChannelsConfig;
  diversity: DiversityConfig;
}

function loadYamlFile<T>(file: string, schema: z.ZodType<T>): T {
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(resolve(CONFIG_DIR, file), "utf8"));
  } catch (err) {
    throw new Error(`config/${file} の読み込みに失敗: ${(err as Error).message}`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    // 設定不備は起動時に大声で落ちる（安全側）。
    throw new Error(`config/${file} のスキーマ検証に失敗:\n${issues}`);
  }
  return parsed.data;
}

export function loadConfig(): AppConfig {
  const models = loadYamlFile("models.yaml", modelsSchema);
  const generation = loadYamlFile("generation.yaml", generationSchema);
  const guard = loadYamlFile("guard.yaml", guardSchema);
  const channels = loadYamlFile("channels.yaml", channelsSchema);
  const diversity = loadYamlFile("diversity.yaml", diversitySchema);

  if (!channels.channels[channels.default]) {
    throw new Error(
      `config/channels.yaml: default="${channels.default}" が channels に存在しません。`,
    );
  }

  // 環境変数 MODEL_NAME は生成モデルの上書きを許す（版固定の例外操作）。
  const override = process.env.MODEL_NAME?.trim();
  if (override) models.generation.model = override;

  return { models, generation, guard, channels, diversity };
}

/** judge ルーブリック＋出荷判定しきい値（config/judge.yaml）。eval ハーネスのみ使用。 */
export function loadJudgeConfig(): JudgeConfig {
  return loadYamlFile("judge.yaml", judgeSchema);
}

/** 投稿前モデレーションの規則カタログ（config/moderation.yaml）。guard が使用。 */
export function loadModerationConfig(): ModerationConfig {
  return loadYamlFile("moderation.yaml", moderationSchema);
}

/** チャネル名から長さバジェットを解決する（未知名は default にフォールバック）。 */
export function resolveChannel(
  channels: ChannelsConfig,
  name?: string,
): { channel: string; maxChars: number; note: string } {
  const channel = name && channels.channels[name] ? name : channels.default;
  const c = channels.channels[channel]!;
  return { channel, maxChars: c.max_chars, note: c.note };
}
