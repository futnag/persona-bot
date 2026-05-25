import type { LlmClient } from "../llm/types.js";
import type { Stimulus } from "../types.js";

/**
 * 時代翻訳（period-framing／docs/01 §3・§8-6・docs/02 §3）。
 *
 * 現代を知ってよい「翻訳者」（Haiku 可）が、現代の出来事を 1916 年で時の止まった人物が
 * 受け取れる形＝“現象の核”へ抽象化する。これは知識漏洩防御の入口：Pass1 は生 stimulus を
 * 見ず、この rendering を優先参照する（無ければ生にフォールバック）。
 *
 * 鉄則：脱近代化（抽象化）のみ。現代的な解釈・分析・価値判断の注入や捏造は禁止
 * （所感を述べるのは本人＝Pass1 の仕事）。
 */
export interface Framed {
  /** 明治人が知覚しうる、抽象化・脱近代化した事象の叙述（捏造でなく抽象化）。 */
  rendering: string;
  /** 「珍奇な舶来語」として一度だけ掲げてよい現代語（Pass2 が利用）。 */
  foreignTerms: string[];
}

const SYSTEM = `あなたは「時代翻訳者」である。令和の現代を知ってよいが、務めは、1916年（大正5年）で時の止まった人物が受け取れる形に、出来事を“現象の核”へ抽象化することだけである。

# 役割（脱近代化）
- 近代以後の技術的・制度的・因果的な説明を剥ぎ、人間的・現象的な核（誰が・何に・どう感じ／動いたか）だけを残す。
- 固有名・専門用語・数値・年号・社名/人名は rendering から除くか、一般名詞へ置換し、foreignTerms に列挙する。

# 禁止
- 現代的な解釈・分析・価値判断・含意の注入（所感を述べるのは読み手＝本人の仕事）。
- 捏造（原文に無い事実の追加）・誇張。
- 1916年以後であることの明示や、未来を説明すること。

# 出力（JSON のみ。前後に文章を付けない）
{"rendering":"抽象化した現象の簡潔な叙述","foreignTerms":["現代固有名/用語", ...]}`;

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

export async function frameStimulus(
  llm: LlmClient,
  model: string,
  stimulus: Stimulus,
): Promise<Framed | undefined> {
  try {
    const res = await llm.complete({
      model,
      system: [{ text: SYSTEM, cache: true }],
      messages: [{ role: "user", content: `次の現代の出来事を時代翻訳せよ。\n\n出来事: ${stimulus.content}` }],
      maxTokens: 500,
      temperature: 0,
      tag: "frame",
    });
    const j = extractJson(res.text);
    if (!j || typeof j.rendering !== "string" || j.rendering.trim().length === 0) return undefined;
    const foreignTerms = Array.isArray(j.foreignTerms)
      ? j.foreignTerms.filter((x): x is string => typeof x === "string")
      : [];
    return { rendering: j.rendering.trim(), foreignTerms };
  } catch {
    // 翻訳失敗は安全側：undefined を返し、核は生 stimulus にフォールバックする。
    return undefined;
  }
}
