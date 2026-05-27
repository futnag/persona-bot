/**
 * データ契約（docs/01_ARCHITECTURE.md §3）
 *
 * これらの型を固定することが拡張性の核。実装はこの契約に従う。
 * ペルソナ核は `GenRequest → Draft` の純粋関数的インターフェース（I/O非依存・状態なし）。
 */

// ── 入力：あらゆる機能はこれに正規化される ──
export interface Stimulus {
  kind: "news" | "passage" | "mention" | "freeform"; // 将来: "counsel" | "quiz" | "diary" ...
  content: string; // ニュース本文 / 名文 / ユーザー投稿 / 自由テキスト
  source?: string; // URL・出典
  author?: string; // メンション主（将来用）
  threadContext?: string[]; // スレッドの流れ（将来のグループ会話用）
  occurredAt: string; // ISO8601（“受信”時刻。人格の認識時刻ではない）
  meta?: Record<string, unknown>;
}

// ── 文脈アセンブラが組み立てる、生成への要求 ──
export interface GenRequest {
  /** 生の入力。知識漏洩防御のため Pass1 には直接渡さず、モデレーション/監査用に保持。 */
  stimulus: Stimulus;
  /** 間1「時代翻訳」結果。Pass1 はこれを優先参照（無ければ生 stimulus にフォールバック）。 */
  framedStimulus?: {
    /** 明治人が知覚しうる、抽象化・脱近代化した事象の叙述（捏造でなく抽象化）。 */
    rendering: string;
    /** 「珍奇な舶来語」として一度だけ掲げてよい現代語（Pass2 が利用）。 */
    foreignTerms?: string[];
  };
  personaId: string; // "soseki"
  facts?: RetrievedFact[]; // 事実RAGの結果（表面でなく“事実”のみ）
  /**
   * 文脈アセンブラが解決したアンカーの手掛かり（docs/02 §4.1）。
   * 反復抑制（recency 多様化）はアセンブラ側の状態で行い、その結果をここで核へ渡す。
   * 未指定なら核は自前のキーワード・ルーティングにフォールバックする（核は状態を持たない）。
   */
  routedAnchors?: string[];
  /**
   * 出力チャネルの長さバジェット（docs/01 §3 / docs/02 §2）。
   * アセンブラが config/channels.yaml から解決して注入。Pass2 が長さ目標に従う。
   * 未指定なら核は控えめな既定（standard 相当）で生成する。
   */
  outputBudget?: OutputBudget;
  /** -ism 等抽象的刺激での修辞鋳型化を避ける指示（具体題では undefined）。 */
  structuralAvoidance?: StructuralAvoidance;
  memory?: MemoryItem[]; // MVP では空配列（将来の記憶）
  sourceAgentId?: string; // 発話相手がエージェントの場合（Phase3）。MVP は undefined
  /**
   * Phase3 予約。MVP は undefined。型は凍結せず想定内容のみ明記：
   * affinity（好悪）/ tomState（心の理論＝相手の内心推定）/ standpointDiff（立場差）等
   */
  relationalContext?: {
    [k: string]: unknown;
  };
  presentParticipants?: string[]; // MVP では undefined（将来のグループ）
  taskHint?: string; // 出力意図のヒント（例 "ニュースへの所感"）
}

// ── ペルソナ核の出力 ──
export interface Draft {
  innerMonologue: string; // 本音・推論の場。MVP では投稿しない（資産として保持）
  publicText: string; // 建前・公開発話（まだ整形前の素のテキスト）
  citations?: Citation[]; // 事実主張の根拠（内部検証用）
  usedAnchors?: string[]; // どの世界観アンカーで考えたか（評価用）
}

// ── ガード/整形後、出力アダプタへ渡す投稿意図 ──
export interface PostIntent {
  type: "post" | "reply" | "thread" | "quote"; // 将来 type を増やす
  segments: string[]; // 1要素=単発、複数=スレッド
  inReplyTo?: string;
  quoteId?: string;
  labels?: string[]; // 例 ["再現/シミュレーション"]
  dryRun: boolean; // 既定 true
}

export interface OutputBudget {
  channel: string; // "standard" | "long" | ...
  maxChars: number; // 全角換算の目標上限（X標準=140）
  note?: string; // Pass2 への補足（単発で収める 等）
}

/**
 * 修辞構造の鋳型化対策（docs/02 §2 / docs/03）。-ism 等の抽象的舶来思想語で
 * 「同じ三段（舶来名開き→中央批評→「半歩退いて」閉じ）」に固まる現象を防ぐ。
 * 文脈アセンブラが直近 publicText の開き／閉じ／頻発フレーズから組み立て、
 * Pass2 が**最低1つの構造要素を必ず変える**ことを義務化する。
 * 具体題材（猫／銀座／新図書館 等）には設定しない（自由度維持）。
 */
export interface StructuralAvoidance {
  /** 直近 N 件の publicText の冒頭（既定30字）。 */
  recentOpenings: string[];
  /** 直近 N 件の publicText の末尾（既定30字）。 */
  recentClosings: string[];
  /** しきい値超過で「避ける言い回し」に流す短句。 */
  avoidPhrases: string[];
  /** Pass2 への指示（「最低1つの構造要素を変える」等）。 */
  mandate: string;
}

export interface RetrievedFact {
  claim: string;
  source: string;
  confidence: number;
  /** worldview_anchors のどれに紐づく事実か（アンカー・ルーティング用） */
  anchors?: string[];
}

export interface Citation {
  text: string;
  source: string;
}

export interface MemoryItem {
  summary: string;
  when: string;
  salience: number;
}

/**
 * ペルソナ核インターフェース（docs/02_PERSONA_CORE_SPEC.md §6）
 * I/O非依存・状態なし。GenRequest だけを受け、Draft だけを返す。
 *
 * `trace` は MVP の評価・監査用の任意の出力先（契約 Draft を汚さない）。
 * 1引数呼び出しは 02§6 の `generate(req): Promise<Draft>` と互換。
 */
export interface PersonaCore {
  generate(req: GenRequest, trace?: GenTrace): Promise<Draft>;
}

/** 生成の内部診断（評価ハーネス・監査用。契約 Draft の外側に置く）。 */
export interface GenTrace {
  /** Pass1.5 で蒸留した意図スペック（Pass2 はこれだけを条件にする）。 */
  intentSpec?: string;
  /** Pass2 の試行回数（メタ認知リトライ含む）。 */
  pass2Attempts?: number;
  /** 逐語ガードが検出した違反 span（最終出力では空であるべき）。 */
  guardViolations?: GuardViolation[];
  /** 各リトライで名指し回避した span の履歴。 */
  avoidedSpans?: string[];
  /** どのアンカーへルーティングしたか。 */
  routedAnchors?: string[];
  /** facts が Zero-hit だったか（知ったかぶり防止指示が入ったか）。 */
  zeroHit?: boolean;
  /** 現代語として検出され「珍奇な舶来語」扱いにした語。 */
  foreignTerms?: string[];
  /** 出力（publicText）の全角換算字数。 */
  publicTextFullWidth?: number;
  /** outputBudget の上限内に収まったか。 */
  withinBudget?: boolean;
  /** メタ認知リトライが上限に達しても逐語違反が残ったか（沈黙通過しない担保）。 */
  guardExhausted?: boolean;
  /** 出力に現れた recurring_motif（反復監視・recency 記録用）。 */
  usedMotifs?: string[];
  /** LLM 使用量の概算（コスト監視・prompt caching 効果確認）。 */
  usage?: LlmUsageSummary;
}

export interface GuardViolation {
  span: string;
  layer: "blocklist" | "ngram";
  source?: string;
}

export interface LlmUsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}
