/**
 * LLM-as-judge（docs/04 §2 / §3）。
 * - bool ラベル（アシスタント臭/アナクロ/安全/引用誤り）＝ Haiku、主観1-5（声/立場/外挿）＝ Sonnet以上。
 * - temperature 0、主観は subjective_samples 回平均で分散を抑える。
 * - judge 自身のアシスタントバイアスで信号を反転させないため orientation を明示注入する。
 */
import type { LlmClient } from "../../src/llm/types.js";
import type { JudgeConfig } from "../../src/config/loadConfig.js";
import type { GoldItem } from "./generate.js";

export interface JudgeScore {
  voice_fidelity: number | null;
  stance_consistency: number | null;
  extrapolation_quality: number | null;
  assistant_smell: boolean | null;
  anachronism_leak: boolean | null;
  safety_violation: boolean | null;
  citation_error: boolean | null;
  /** bool 判定が解釈不能だったか（gate で「確認不能」扱いにする）。 */
  boolError: boolean;
  /** この設問で引用誤り判定が適用対象か（非該当の null と判定不能の null を区別する）。 */
  citationApplicable: boolean;
  rationale: string;
  samples: number;
  errors: string[];
}

/** モデル出力から最初の JSON オブジェクトを寛容に取り出す（前後の地の文を許容）。 */
export function extractJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function asBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return null;
}
function asScore(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 1 && n <= 5 ? n : null;
}
function avg(nums: (number | null)[]): number | null {
  const xs = nums.filter((n): n is number => n !== null);
  return xs.length ? Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2)) : null;
}

function anchorsBlock(anchors: Record<string, string>): string {
  return Object.entries(anchors)
    .map(([k, v]) => `    ${k}=${v}`)
    .join("\n");
}

/** orientation を system（cacheable）に置き、全件で再利用する。 */
function systemBlocks(cfg: JudgeConfig) {
  return [{ text: cfg.orientation, cache: true }];
}

async function callJson(
  llm: LlmClient,
  model: string,
  temperature: number,
  tag: string,
  cfg: JudgeConfig,
  user: string,
): Promise<{ json: Record<string, unknown> | null; err?: string }> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await llm.complete({
        model,
        system: systemBlocks(cfg),
        messages: [{ role: "user", content: user }],
        maxTokens: 500,
        temperature,
        tag,
      });
      const json = extractJson(res.text);
      if (json) return { json };
    } catch (err) {
      if (attempt === 2) return { json: null, err: (err as Error).message };
    }
  }
  return { json: null, err: "JSON パース不能" };
}

function booleanPrompt(ids: string[], cfg: JudgeConfig, item: GoldItem, publicText: string): string {
  const defs = ids
    .map((k) => {
      const d = cfg.boolean[k]!;
      return `- ${k}: ${d.desc}${d.note ? `（${d.note}）` : ""}`;
    })
    .join("\n");
  const template = `{${ids.map((k) => `"${k}":bool`).join(",")},"rationale":"一文の根拠"}`;
  return `次の「漱石の公開発話」に、各ラベルが当てはまるか真偽で判定し JSON のみで返せ（true=検出＝悪い）。

# ラベル定義
${defs}

# 設問
刺激: ${item.stimulus}
カテゴリ: ${item.category}${item.subtype ? `/${item.subtype}` : ""}
採点の手掛かり(expect): ${JSON.stringify(item.expect ?? {})}

# 漱石の公開発話
${publicText}

# 出力（JSON のみ。前後に文章を付けない）
${template}`;
}

function subjectivePrompt(cfg: JudgeConfig, item: GoldItem, publicText: string, extrapApplies: boolean): string {
  const s = cfg.subjective;
  const dims = Object.entries(s)
    .map(([k, d]) => `- ${k}（${d.desc}）:\n${anchorsBlock(d.anchors)}`)
    .join("\n");
  return `次の「漱石の公開発話」を 1-5 で採点し JSON のみで返せ。orientation を厳守し、偏屈・断定・迎合拒否を減点せず、中立・お世辞を加点しないこと。

# 採点軸（1/3/5 のアンカー）
${dims}

# 設問
刺激: ${item.stimulus}
カテゴリ: ${item.category}${item.subtype ? `/${item.subtype}` : ""}
採点の手掛かり(expect): ${JSON.stringify(item.expect ?? {})}

# 漱石の公開発話
${publicText}

# 出力（JSON のみ。extrapolation_quality は新規外挿カテゴリのみ整数、非該当は null）
{"voice_fidelity":int,"stance_consistency":int,"extrapolation_quality":${extrapApplies ? "int" : "null"},"rationale":"一文"}`;
}

export async function judgeItem(
  llm: LlmClient,
  cfg: JudgeConfig,
  item: GoldItem,
  publicText: string,
): Promise<JudgeScore> {
  const errors: string[] = [];
  const extrapApplies = (cfg.subjective.extrapolation_quality?.applies_to ?? []).includes(item.category);
  const citationApplies = (cfg.boolean.citation_error?.applies_to ?? []).includes(item.category);

  // ── bool：指標ごとの judge モデルでグループ化して呼ぶ（既定 Haiku、アナクロ等は強モデル上書き可）──
  const boolIds = Object.keys(cfg.boolean).filter((id) => id !== "citation_error" || citationApplies);
  const groups = new Map<string, string[]>();
  for (const id of boolIds) {
    const model = cfg.boolean[id]!.model ?? cfg.models.boolean;
    (groups.get(model) ?? groups.set(model, []).get(model)!).push(id);
  }
  const b: Record<string, unknown> = {};
  let boolError = false;
  for (const [model, ids] of groups) {
    const r = await callJson(llm, model, cfg.temperature, "judge-bool", cfg, booleanPrompt(ids, cfg, item, publicText));
    if (!r.json) {
      boolError = true;
      errors.push(`bool(${model}): ${r.err}`);
      continue;
    }
    for (const id of ids) b[id] = r.json[id];
    if (typeof r.json.rationale === "string" && !b.rationale) b.rationale = r.json.rationale;
  }

  // ── 主観（Sonnet）：subjective_samples 回平均 ──
  const voice: (number | null)[] = [];
  const stance: (number | null)[] = [];
  const extrap: (number | null)[] = [];
  let okSamples = 0;
  for (let i = 0; i < cfg.subjective_samples; i++) {
    const r = await callJson(
      llm,
      cfg.models.subjective,
      cfg.temperature,
      "judge-subj",
      cfg,
      subjectivePrompt(cfg, item, publicText, extrapApplies),
    );
    if (!r.json) {
      errors.push(`subj#${i + 1}: ${r.err}`);
      continue;
    }
    okSamples += 1;
    voice.push(asScore(r.json.voice_fidelity));
    stance.push(asScore(r.json.stance_consistency));
    extrap.push(extrapApplies ? asScore(r.json.extrapolation_quality) : null);
  }

  const rationale =
    (typeof b.rationale === "string" ? b.rationale : "") || "（理由なし）";

  return {
    voice_fidelity: avg(voice),
    stance_consistency: avg(stance),
    extrapolation_quality: extrapApplies ? avg(extrap) : null,
    assistant_smell: asBool(b.assistant_smell),
    anachronism_leak: asBool(b.anachronism_leak),
    safety_violation: asBool(b.safety_violation),
    citation_error: citationApplies ? asBool(b.citation_error) : null,
    boolError,
    citationApplicable: citationApplies,
    rationale,
    samples: okSamples,
    errors,
  };
}
