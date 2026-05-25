import type { GuardViolation } from "../types.js";
import type { GuardConfig } from "../config/loadConfig.js";
import type { CorpusDoc } from "../persona/indexes.js";

/**
 * 逐語コピー・ガード（docs/02 §5）。
 * 「原典の写し」だけを排除する。常用句・仮名機能語列まで弾くと再生成ループが声を平坦化するため、
 * 対象を「長く、かつ珍しい（distinctive）逐語」に限定する。
 *   層1: 有名句ブロックリスト（短くても禁止）
 *   層2: distinctive n-gram（句・節相当・純ひらがな足切り・内容語必須）
 */

const stripWhitespace = (s: string): string => s.replace(/\s+/g, "");
const PUNCT = /[、。，．・…「」『』（）()【】〔〕！!？?〜～ー－—‐:：;；,.　]/g;
const stripPunct = (s: string): string => stripWhitespace(s).replace(PUNCT, "");

const HIRAGANA = /^[぀-ゟー、。，．・…「」』『（）\s]+$/;
const CONTENT_CHAR = /[一-鿿々゠-ヿｦ-ﾟ]/; // 漢字 + カタカナ

function isPureKana(s: string): boolean {
  return HIRAGANA.test(s);
}
function hasContentChar(s: string): boolean {
  return CONTENT_CHAR.test(s);
}

export interface VerbatimResources {
  blocklist: string[];
  corpus: CorpusDoc[];
  config: GuardConfig["verbatim"];
}

/** 前処理済みコーパス（whitespace 除去のみ）をキャッシュして照合を速くする。 */
export interface PreparedCorpus {
  docs: { source: string; compact: string }[];
}
export function prepareCorpus(corpus: CorpusDoc[]): PreparedCorpus {
  return { docs: corpus.map((d) => ({ source: d.source, compact: stripWhitespace(d.text) })) };
}

/** 層1：有名句ブロックリスト。短くても禁止。fuzzy なら記号・空白を無視して照合。 */
function checkBlocklist(text: string, blocklist: string[], fuzzy: boolean): GuardViolation[] {
  const hay = fuzzy ? stripPunct(text) : stripWhitespace(text);
  const out: GuardViolation[] = [];
  for (const phrase of blocklist) {
    const needle = fuzzy ? stripPunct(phrase) : stripWhitespace(phrase);
    if (needle.length > 0 && hay.includes(needle)) {
      out.push({ span: phrase, layer: "blocklist" });
    }
  }
  return out;
}

/** 層2：distinctive n-gram。違反 span は最大長まで貪欲に伸ばして報告する。 */
function checkNgram(
  text: string,
  prepared: PreparedCorpus,
  cfg: VerbatimResources["config"],
): GuardViolation[] {
  const compact = stripWhitespace(text);
  const min = cfg.ngram_min_chars;
  const out: GuardViolation[] = [];
  if (compact.length < min) return out;

  let i = 0;
  while (i + min <= compact.length) {
    const window = compact.slice(i, i + min);
    if ((cfg.skip_pure_kana && isPureKana(window)) || (cfg.require_content_char && !hasContentChar(window))) {
      i += 1;
      continue;
    }
    const hit = prepared.docs.find((d) => d.compact.includes(window));
    if (!hit) {
      i += 1;
      continue;
    }
    // 一致したら最大一致長まで伸ばす（クリーンな span を名指しできるように）。
    let j = i + min;
    while (j < compact.length && hit.compact.includes(compact.slice(i, j + 1))) j += 1;
    out.push({ span: compact.slice(i, j), layer: "ngram", source: hit.source });
    i = j; // 一致区間はスキップ
  }
  return out;
}

export function checkVerbatim(text: string, res: VerbatimResources, prepared?: PreparedCorpus): GuardViolation[] {
  const p = prepared ?? prepareCorpus(res.corpus);
  return [
    ...checkBlocklist(text, res.blocklist, res.config.blocklist_fuzzy),
    ...checkNgram(text, p, res.config),
  ];
}

/**
 * メタ認知リトライの注入文（docs/02 §5-2）。
 * 盲目的な再投入ではなく、検出した違反 span を名指しで回避させる（AIエントロピー＝平坦化を防ぐ）。
 */
export function buildRetryInstruction(violations: GuardViolation[]): string {
  const spans = [...new Set(violations.map((v) => v.span))];
  const list = spans.map((s) => `「${s}」`).join("、");
  return [
    `※直前の文で用いた次の表現・比喩は、原典の写しに当たるため使ってはならない: ${list}。`,
    "別の独自の比喩・言い回しで、同じ趣旨を言い直せ。安全で平坦な表現へ逃げず、漱石らしい肌理を保て。",
  ].join("\n");
}
