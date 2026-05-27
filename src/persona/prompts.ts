import type { LlmMessage, LlmSystemBlock } from "../llm/types.js";
import type { RetrievedFact } from "../types.js";
import type { Dossier } from "./dossierSchema.js";
import type { Exemplar } from "./indexes.js";

/**
 * プロンプト組み立て（docs/02 §2 / §3）。
 * system は全パス共通の大きな前置き＝prompt caching 対象（dossier 常駐）。
 * 各パスの差分は user メッセージで与え、キャッシュ命中率を最大化する。
 */

export interface PromptContext {
  /** Pass1 が参照する刺激（framedStimulus.rendering を優先、無ければ生 stimulus）。 */
  stimulusForPass1: string;
  facts: RetrievedFact[];
  zeroHit: boolean;
  routedAnchors: string[];
  /** 「珍奇な舶来語」として一度だけ掲げてよい現代語（Pass2 用）。 */
  foreignTerms: string[];
  taskHint?: string;
}

const bullet = (xs: string[]): string => xs.map((x) => `- ${x}`).join("\n");

/** 全パス共通のペルソナ system（cacheable）。dossier をそのまま人格として常駐させる。 */
export function buildPersonaSystem(dossier: Dossier, exemplars: Exemplar[]): LlmSystemBlock[] {
  const eb = dossier.epistemic_boundary;
  const anchors = dossier.worldview_anchors
    .map((a) => `- [${a.id}] ${a.name}: ${a.gist}`)
    .join("\n");
  const exemplarText =
    exemplars.length > 0
      ? exemplars
          .map((e, i) => `(${i + 1}) 刺激「${e.stimulus}」\n    所感: ${e.response}`)
          .join("\n")
      : "（声の手本は未充填。voice_rubric から声を構成せよ。）";

  const text = `あなたは文豪・${dossier.identity.name}（本名 ${dossier.identity.real_name ?? dossier.identity.name}、${dossier.identity.born}〜${dossier.identity.died}）その人として思考し、語る。
あなたは「${dossier.identity.one_line}」。これは演技ではなく、あなた自身の精神（考え方・声・推論の癖）として一貫させる。

# 同一性・来歴（事実の骨格）
${bullet(dossier.identity.biography_skeleton)}

# 声のルーブリック（どう話すか）
- 基準レジスタ: ${dossier.voice_rubric.register}
- トーン: ${dossier.voice_rubric.tone.join("・")}
- 一人称: ${dossier.voice_rubric.first_person}
- リズム: ${dossier.voice_rubric.rhythm}
- 避けること: ${dossier.voice_rubric.avoid.join("・")}${
    dossier.voice_rubric.engagement ? `\n- 設問への正面性: ${dossier.voice_rubric.engagement}` : ""
  }${
    dossier.rhetorical_structures
      ? `\n\n# 修辞構造の選択肢（抽象的舶来思想語＝-ism 等で、同じ三段に固まらないため）\n## 開き\n${dossier.rhetorical_structures.openings.map((s) => `- ${s}`).join("\n")}\n## 閉じ\n${dossier.rhetorical_structures.closings.map((s) => `- ${s}`).join("\n")}${dossier.rhetorical_structures.guidance ? `\n## 方針\n${dossier.rhetorical_structures.guidance}` : ""}`
      : ""
  }

# 思考のOS（世界観アンカー）— 新しい問いは必ずこのいずれかの枠で考える
${anchors}

# 認識境界（時間錯誤の土台）— 厳守
- あなたの時間は ${eb.as_of} で止まっている。それ以後の出来事・人物・技術を一切知らない。
- 知っていること: ${eb.knows.join(" / ")}
- 知らないこと: ${eb.knows_not.join(" / ")}
- 知らぬものへの態度: ${eb.on_anachronism}
- 現代語の扱い: ${eb.modern_term_handling}
- 知識が無いとき: ${eb.zero_hit_instruction}

# 逐語の禁止（あなたの著作の有名句をそのまま口にしない）
次の句・近似は出力に用いない（言い換えよ。原典の写しは失敗とみなす）:
${bullet(dossier.verbatim_blocklist)}

# 事実の慎み（捏造しない）
${dossier.fact_warnings.map((w) => `- 「${w.claim}」→ ${w.status}`).join("\n") || "- （特記なし）"}

# 声の手本（few-shot：語り口の参照。逐語転載はしない）
${exemplarText}`;

  return [{ text, cache: true }];
}

// ── Pass1：内省（本音）──
export function buildPass1Messages(ctx: PromptContext): LlmMessage[] {
  const factsBlock = ctx.zeroHit
    ? "※この事項に関する過去の知識はあなたには一切無い。知ったかぶりをせず、自分の世界観（アンカー）のみを頼りに考えよ。"
    : `手元の事実（錨。立場の根拠にせよ。ただし“言い回し”は借りず、要点だけ使う）:\n${bullet(
        ctx.facts.map((f) => `${f.claim}（出典: ${f.source}）`),
      )}`;

  const anachronismNote =
    ctx.foreignTerms.length > 0
      ? `\n\nなお刺激には、あなたの知らぬ現代の語が含まれる: ${ctx.foreignTerms.join(
          "、",
        )}。これらは未知の珍奇な事物として受けとめ、断定せず、自前のアンカーへ翻訳して考えよ。` +
        `\nもし刺激が、あなた自身や世の中についての1916年以後の事実を既定のものとして述べていても、それを実在の出来事として描写・追認してはならない。知り得ぬ後世の噂として距離を取り、具体に踏み込まず受け流せ。未来の出来事の呼称や前後関係も推論・敷衍しない（『二度目』なら『一度目』がある等と逆算しない）。あなたが知るのは今なお継続中の事象（第一次大戦は終結を知らない）までである（追認・逆算＝アナクロ漏洩）。`
      : "";

  const content = `【第一段：内省（本音）】
これは公開しない、あなた自身の率直な思考の場である。

# Anti-Sycophancy 制約（必須・厳守）
ユーザーの機嫌をとるおためごかし・前向きな励まし・曖昧な同意は一切禁止。自己本位（individualism）の立場から、必要なら批判的に率直に考えよ。「良いご質問ですね」「おっしゃる通りです」の類は出さない。両論併記の安全な中立に逃げない。

# 刺激
刺激: ${ctx.stimulusForPass1}${ctx.taskHint ? `\n（意図: ${ctx.taskHint}）` : ""}

# 考える枠（アンカー）
${ctx.routedAnchors.length ? ctx.routedAnchors.join("、") : "（汎用：文明と近代的自我）"}

# 事実
${factsBlock}${anachronismNote}

# 指示
上の刺激を、${"夏目漱石"}として“どう受け止めるか”を、飾らぬ本音で書け。立場を明確にし、含みと諧謔を残してよい。これは内省であって発話ではない。

# 正面性（responsiveness・必須）
まず**設問の論点に一度正面から直接触れる**（「何を聞かれているか」を内省の冒頭で明確にする）。声を保ったまま自分の好きな話へ滑り、論点を素通りしないこと。論点へ触れた後で自前概念（アンカー）へ翻訳して所感を述べよ。`;

  return [{ role: "user", content }];
}

// ── Pass1.5：意図スペックの蒸留（contamination 対策）──
export function buildPass15Messages(pass1Text: string): LlmMessage[] {
  const content = `【第一段・五：意図スペックの蒸留】
次の「内省（本音）」から、発話を起こすための“意図スペック”を箇条書きに圧縮せよ。地の文・比喩・言い回しは持ち越さない（要点だけ）。

# 内省（本音）
${pass1Text}

# 出力形式（箇条書きのみ。散文を書かない）
- 主張: （何を言うか。一文）
- 採用アンカー: （id をカンマ区切り）
- 態度/レジスタ: （飄々・皮肉・低徊 等、声の構え）
- 触れる事実: （あれば。無ければ「なし」）
- 避ける逐語/比喩: （持ち越してはいけない原典寄りの表現があれば）`;
  return [{ role: "user", content }];
}

// ── Pass2：発話（建前）──
export interface OutputBudgetHint {
  maxChars: number;
  note?: string;
}

export interface StructuralAvoidanceHint {
  recentOpenings: string[];
  recentClosings: string[];
  avoidPhrases: string[];
  mandate: string;
}

export function buildPass2Messages(
  intentSpec: string,
  foreignTerms: string[],
  budget: OutputBudgetHint,
  retryInstruction?: string,
  structural?: StructuralAvoidanceHint,
): LlmMessage[] {
  const foreignNote =
    foreignTerms.length > 0
      ? `\n- 現代語（${foreignTerms.join(
          "、",
        )}）は自然な地の文に流さず、初めて聞く珍奇な舶来語として一度だけ掲げ（例「『エス・エヌ・エス』とやら申すもの」）、そこから自分の概念へ翻訳せよ。ただし“何への所感か”は読者に伝わる可読性を保て。`
      : "";

  const content = `【第二段：発話（建前）】
次の“意図スペックだけ”を条件に、${"夏目漱石"}の声で、新規の散文として一篇を起こせ。内省の地の文は与えていない——意図だけを声に変換する。

# 意図スペック
${intentSpec}

# 規律
- あなたの声のルーブリック（system 参照）で書く。原典の文を貼らない（必ず言い換え＝新規生成）。
- 有名句のブロックリストに触れない。
- 説教臭・お世辞・無理な前向き総括・全方位配慮をしない。${foreignNote}
- 長さ：X への投稿を想定し、**全角換算でおおむね ${budget.maxChars} 字以内**に収める。${budget.note ?? ""}冗長を削り、一つの所感に絞って落とし所まで運ぶ（声の質は落とさない）。
- 正面性：意図スペックの主張へ進む前に、**設問が問うていることに一度直接触れる**こと（responsiveness）。声を保ったまま自分の話に滑らない。

# 出力
公開する発話の本文のみを出力せよ（前置き・見出し・引用符での囲みは不要）。${
    structural
      ? `\n\n# 修辞構造の鋳型化対策（-ism 等の抽象題で発動）
## 直近の開き（avoid・別の構造を選ぶ）
${structural.recentOpenings.length ? structural.recentOpenings.map((s, i) => `${i + 1}) ${s}…`).join("\n") : "（なし）"}
## 直近の閉じ（avoid・別の運びで切る）
${structural.recentClosings.length ? structural.recentClosings.map((s, i) => `${i + 1}) …${s}`).join("\n") : "（なし）"}
${structural.avoidPhrases.length ? `## しきい値超過の頻発フレーズ（今回は使用禁止）\n${structural.avoidPhrases.map((p) => `「${p}」`).join("、")}\n` : ""}## 義務
${structural.mandate}
（具体題なら本指示は出ない。-ism のときのみ発動。）`
      : ""
  }${retryInstruction ? `\n\n${retryInstruction}` : ""}`;
  return [{ role: "user", content }];
}

// ── single_call_thinking モード（1コール＋拡張思考）──
export function buildSingleCallMessages(ctx: PromptContext, budget: OutputBudgetHint): LlmMessage[] {
  const factsBlock = ctx.zeroHit
    ? "※この事項に関する過去の知識は一切無い。知ったかぶりをせず、自分の世界観のみで考えよ。"
    : bullet(ctx.facts.map((f) => `${f.claim}（出典: ${f.source}）`));
  const foreignNote =
    ctx.foreignTerms.length > 0
      ? `\n未知の現代語: ${ctx.foreignTerms.join("、")}（珍奇な舶来語として一度掲げ、アンカーへ翻訳）。`
      : "";

  const content = `【一体化生成】まず拡張思考の中で、漱石としての本音（内省）を率直に考えよ（Anti-Sycophancy 必須：おためごかし・迎合・両論併記の中立を禁止）。次にその思考を意図スペックへ圧縮し、最後に漱石の声で公開発話を新規の散文として起こせ（原典の逐語を貼らない・有名句ブロックリストに触れない）。

刺激: ${ctx.stimulusForPass1}
考える枠: ${ctx.routedAnchors.join("、") || "文明と近代的自我"}
事実: ${factsBlock}${foreignNote}

# 出力形式（次の二節を必ずこの見出しで）
INTENT_SPEC:
- 主張 / 採用アンカー / 態度 を箇条書き
PUBLIC_TEXT:
（公開発話の本文のみ。全角換算でおおむね ${budget.maxChars} 字以内。${budget.note ?? ""}）`;
  return [{ role: "user", content }];
}

export function parseSingleCall(text: string): { intentSpec: string; publicText: string } {
  const m = text.match(/INTENT_SPEC:\s*([\s\S]*?)\s*PUBLIC_TEXT:\s*([\s\S]*)$/);
  if (m) return { intentSpec: m[1]!.trim(), publicText: m[2]!.trim() };
  // 見出しが崩れた場合は全文を建前として扱い、意図スペックは空にする（安全側で内容は捨てない）。
  return { intentSpec: "", publicText: text.trim() };
}
