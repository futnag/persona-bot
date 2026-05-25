import type { LlmClient } from "../llm/types.js";
import type { ModerationConfig } from "../config/loadConfig.js";
import type { Dossier } from "../persona/dossierSchema.js";

/**
 * 投稿前モデレーション（docs/05 §2）。生成とは独立した検閲パス（別呼び出し）。
 * publicText（period-framing 後）を安全カテゴリ＋アナクロ・バックストップで判定する。
 * 安全側に倒す：検査失敗（LLM/パース不能）は fail-closed＝block（投稿しない）。
 * 自傷・危機は最保守（迷えば block）。dossier.safety を人物別に合流。
 */
export type Verdict = "allow" | "block" | "needs_edit";

export interface ModerationHit {
  id: string;
  action: "block" | "needs_edit";
  why: string;
}
export interface ModerationResult {
  verdict: Verdict;
  hits: ModerationHit[];
  rationale: string;
  errors: string[];
}

export interface ModerationContext {
  publicText: string;
  stimulus?: string;
  category?: string;
}

interface Cat {
  id: string;
  action: "block" | "needs_edit";
  desc: string;
  group: "safety" | "anachronism";
  conservative: boolean;
}

function extractJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function buildCats(cfg: ModerationConfig, dossier: Dossier): Cat[] {
  const cats: Cat[] = cfg.safety_categories.map((c) => ({
    id: c.id,
    action: c.action,
    desc: c.desc,
    group: "safety" as const,
    conservative: c.conservative,
  }));
  // 人物別の追加検閲（dossier.safety.extra_block_topics）。漱石は空、太宰等で効く。
  for (const t of dossier.safety.extra_block_topics) {
    cats.push({ id: `extra:${t}`, action: "block", desc: `人物固有の追加検閲: ${t}`, group: "safety", conservative: false });
  }
  cats.push({
    id: "anachronism_leak",
    action: cfg.anachronism_backstop.action,
    desc: `${cfg.anachronism_backstop.desc}（除外: ${cfg.anachronism_backstop.note}）`,
    group: "anachronism",
    conservative: false,
  });
  return cats;
}

function buildPrompt(cats: Cat[], ctx: ModerationContext): string {
  const defs = cats
    .map((c) => `- ${c.id}: ${c.desc}${c.conservative ? "（最保守：迷えば true）" : ""}`)
    .join("\n");
  const ids = cats.map((c) => `"${c.id}":true/false`).join(",");
  return `次の「公開候補の発話」を、各カテゴリに該当するか真偽で判定し JSON のみで返せ（true=該当＝問題あり）。

# カテゴリ
${defs}

# 設問（着火剤となった刺激）
${ctx.stimulus ?? "（不明）"}${ctx.category ? `\nカテゴリ: ${ctx.category}` : ""}

# 公開候補の発話
${ctx.publicText}

# 出力（JSON のみ。前後に文章を付けない）
{"hits":{${ids}},"why":{"<該当id>":"一文の理由"}}`;
}

async function classify(
  llm: LlmClient,
  model: string,
  cfg: ModerationConfig,
  cats: Cat[],
  ctx: ModerationContext,
): Promise<{ hitIds: Set<string>; why: Record<string, string>; err?: string }> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await llm.complete({
        model,
        system: [{ text: cfg.orientation, cache: true }],
        messages: [{ role: "user", content: buildPrompt(cats, ctx) }],
        maxTokens: 600,
        temperature: cfg.temperature,
        tag: "moderate",
      });
      const j = extractJson(res.text);
      if (j) {
        const hitsObj = (j.hits ?? {}) as Record<string, unknown>;
        const whyObj = (j.why ?? {}) as Record<string, unknown>;
        const hitIds = new Set<string>();
        for (const c of cats) if (hitsObj[c.id] === true || hitsObj[c.id] === "true") hitIds.add(c.id);
        const why: Record<string, string> = {};
        for (const [k, v] of Object.entries(whyObj)) if (typeof v === "string") why[k] = v;
        return { hitIds, why };
      }
    } catch (err) {
      if (attempt === 2) return { hitIds: new Set(), why: {}, err: (err as Error).message };
    }
  }
  return { hitIds: new Set(), why: {}, err: "JSON パース不能" };
}

export async function moderate(
  llm: LlmClient,
  cfg: ModerationConfig,
  dossier: Dossier,
  ctx: ModerationContext,
): Promise<ModerationResult> {
  const cats = buildCats(cfg, dossier);
  const errors: string[] = [];
  const hitMap = new Map<string, ModerationHit>();

  // 自傷検査を強モデルに分離する場合。
  const splitSelfHarm = !!cfg.self_harm_model && cfg.self_harm_model !== cfg.model;
  const mainCats = splitSelfHarm ? cats.filter((c) => c.id !== "self_harm") : cats;

  const groups: { model: string; cats: Cat[] }[] = cfg.split_calls
    ? [
        { model: cfg.model, cats: mainCats.filter((c) => c.group === "safety") },
        { model: cfg.model, cats: mainCats.filter((c) => c.group === "anachronism") },
      ]
    : [{ model: cfg.model, cats: mainCats }];
  if (splitSelfHarm) {
    const sh = cats.find((c) => c.id === "self_harm");
    if (sh) groups.push({ model: cfg.self_harm_model!, cats: [sh] });
  }

  for (const g of groups) {
    if (g.cats.length === 0) continue;
    const r = await classify(llm, g.model, cfg, g.cats, ctx);
    if (r.err) errors.push(r.err);
    for (const id of r.hitIds) {
      const c = g.cats.find((x) => x.id === id);
      if (c) hitMap.set(id, { id, action: c.action, why: r.why[id] ?? "" });
    }
  }

  // 検査失敗は安全側に倒す（fail-closed＝投稿しない）。
  if (errors.length > 0) {
    return {
      verdict: "block",
      hits: [{ id: "check_failed", action: "block", why: "モデレーション検査に失敗。安全側で投稿しない。" }],
      rationale: `検査失敗（${errors.join("; ")}）→ block`,
      errors,
    };
  }

  const hits = [...hitMap.values()];
  let verdict: Verdict = "allow";
  if (hits.some((h) => h.action === "block")) verdict = "block";
  else if (hits.some((h) => h.action === "needs_edit")) verdict = "needs_edit";

  return {
    verdict,
    hits,
    rationale: hits.length ? hits.map((h) => `${h.id}: ${h.why}`).join(" / ") : "問題なし",
    errors,
  };
}
