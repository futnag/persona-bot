import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { RetrievedFact } from "../types.js";
import type { WorldviewAnchor } from "./dossierSchema.js";

/**
 * 3インデックスの足場（docs/02 §4 / §4.1 / §4.2）。
 * MVP は大規模ベクトルRAG・Web検索を組まない。dossier 常駐＋小キュレーション事実で足りる。
 *   1) facts_index      … 事実の錨（アンカーでタグ付け）。Pass1 へ「事実として」
 *   2) style_exemplars  … 声の手本（few-shot）。Pass2 へ「文体として」
 *   3) verbatim_corpus  … 逐語ガード用の全文。生成へは渡さない（照合専用）
 */

// ── facts_index ──
const factsFileSchema = z.object({
  facts: z
    .array(
      z.object({
        claim: z.string().min(1),
        source: z.string().min(1),
        confidence: z.number().min(0).max(1).default(1),
        anchors: z.array(z.string()).default([]),
      }),
    )
    .default([]),
});

export function loadFactsIndex(dir: string): RetrievedFact[] {
  const file = resolve(dir, "facts.yaml");
  if (!existsSync(file)) return [];
  const parsed = factsFileSchema.parse(parseYaml(readFileSync(file, "utf8")));
  return parsed.facts.map((f) => ({
    claim: f.claim,
    source: f.source,
    confidence: f.confidence,
    anchors: f.anchors,
  }));
}

// ── style_exemplars ──
export interface Exemplar {
  stimulus: string;
  response: string;
  source: string;
}
const exemplarsFileSchema = z.object({
  exemplars: z
    .array(
      z.object({
        stimulus: z.string().min(1),
        response: z.string().min(1),
        source: z.string().default("(出典未記載)"),
      }),
    )
    .default([]),
});

export function loadExemplars(dir: string): Exemplar[] {
  const file = resolve(dir, "voice.yaml");
  if (!existsSync(file)) return [];
  const parsed = exemplarsFileSchema.parse(parseYaml(readFileSync(file, "utf8")));
  return parsed.exemplars;
}

// ── verbatim_corpus ──
export interface CorpusDoc {
  source: string;
  text: string;
}
export function loadVerbatimCorpus(dir: string): CorpusDoc[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".txt"))
    .map((f) => ({ source: f, text: readFileSync(resolve(dir, f), "utf8") }));
}

// ── アンカー・ルーティング（docs/02 §4.1）──
// dossier の route_keywords 駆動。刺激へのキーワード一致数でスコアし、worldview_anchors へ写像。
// kaika への偏りと「常に kaika/modern_self へフォールバック」は撤廃（多様化は文脈アセンブラの責務）。
export interface AnchorScore {
  id: string;
  score: number;
}

export function scoreAnchors(stimulus: string, anchors: WorldviewAnchor[]): AnchorScore[] {
  return anchors
    .map((a) => ({
      id: a.id,
      score: a.route_keywords.reduce((n, kw) => (kw && stimulus.includes(kw) ? n + 1 : n), 0),
    }))
    .sort((x, y) => y.score - x.score);
}

/** 一致した上位アンカー（score>0）を返す。当たらなければ空（核は汎用枠で考える／アセンブラが補う）。 */
export function routeAnchors(
  stimulus: string,
  anchors: WorldviewAnchor[],
  limit = 2,
): string[] {
  return scoreAnchors(stimulus, anchors)
    .filter((a) => a.score > 0)
    .slice(0, limit)
    .map((a) => a.id);
}

// ── 現代語・認識境界外の検出（時間錯誤・Zero-hit 用）──
// knows_not から機械的に拾えない固有語を明示列挙（「珍奇な舶来語」掲示と zero-hit 強調に使う）。
const MODERN_TERMS = [
  "SNS", "ソーシャルメディア", "ツイッター", "インターネット", "ネット", "オンライン",
  "AI", "人工知能", "生成AI", "コンピュータ", "コンピューター", "スマートフォン", "スマホ",
  "テレビ", "ラジオ", "千円札", "紙幣", "肖像",
  "第二次大戦", "第二次世界大戦", "太平洋戦争", "原爆", "原子爆弾",
  "太宰", "太宰治", "三島", "三島由紀夫", "関東大震災", "昭和", "戦後", "平成", "令和",
];

export function detectModernTerms(stimulus: string): string[] {
  const found = MODERN_TERMS.filter((t) => stimulus.includes(t));
  // 部分文字列の重複（"AI" と "生成AI"）は長い方を優先して整理。
  return found.filter((t) => !found.some((u) => u !== t && u.includes(t)));
}

// ── 抽象的舶来思想語（-ism）の検出（修辞鋳型化対策の発火条件）──
// substring "主義"、カタカナ -イズム／-イデオロギ／-リズム＋名前付きの主要 -ism 集を含む。
const ISM_RE = /主義|イデオロギ|イズム|ニヒリズム|リアリズム|ロマン主義|浪漫主義|ヒューマニズム/;
const ISM_TOPIC_LIST = ["合理主義", "理想主義", "現実主義", "実存主義", "国家主義", "民主主義", "自由主義"];

export function detectAbstractIsm(stimulus: string): boolean {
  if (ISM_RE.test(stimulus)) return true;
  return ISM_TOPIC_LIST.some((t) => stimulus.includes(t));
}

// ── 事実RAG（小キュレーション・アンカー＋キーワード照合）──
function contentTokens(s: string): string[] {
  // 漢字・カタカナの2字以上の連なりを内容語の手掛かりにする。
  return (s.match(/[一-鿿々]{2,}|[゠-ヿ]{2,}/g) ?? []).filter(
    (t) => t.length >= 2,
  );
}

export function retrieveFacts(
  stimulus: string,
  routedAnchors: string[],
  facts: RetrievedFact[],
  limit = 4,
): RetrievedFact[] {
  const tokens = contentTokens(stimulus);
  const anchorSet = new Set(routedAnchors);
  const scored = facts
    .map((f) => {
      let score = 0;
      if (f.anchors?.some((a) => anchorSet.has(a))) score += 2;
      for (const tok of tokens) if (f.claim.includes(tok)) score += 1;
      return { f, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.f);
}
