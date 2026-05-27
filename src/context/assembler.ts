import type { GenRequest, RetrievedFact, Stimulus, StructuralAvoidance } from "../types.js";
import type { ChannelsConfig, DiversityConfig } from "../config/loadConfig.js";
import { resolveChannel } from "../config/loadConfig.js";
import type { Dossier } from "../persona/dossierSchema.js";
import { detectAbstractIsm, retrieveFacts, scoreAnchors } from "../persona/indexes.js";
import type { LlmClient } from "../llm/types.js";
import { frameStimulus } from "./periodFraming.js";

/** 時代翻訳器（period-framing）。未指定なら framing を行わない（gold_set 等は非フレーミング）。 */
export interface Framer {
  llm: LlmClient;
  model: string;
}

/**
 * 文脈アセンブラ（docs/01 §4 / docs/02 §4.1 / docs/04）。
 *
 * MVP の責務：
 *  - 事実RAG（アンカー・ルーティング＋小キュレーション照合）。
 *  - アンカー・ルーティングの権限を持ち、**反復抑制（recency 多様化）の状態**をここで保持する
 *    （ペルソナ核は状態を持たない。アセンブラが routedAnchors と variety 注記を GenRequest で渡す）。
 *  - 出力チャネルの長さバジェット（outputBudget）を config/channels から解決して注入。
 *
 * シーム（未実装）：framedStimulus（period-framing 翻訳器＝M3）／memory・relationalContext 等（Phase 3-4）。
 * 永続記憶は Phase 4。ここでの recency は単一ラン内のインメモリのみ（過剰実装しない）。
 */
export interface BuildOptions {
  taskHint?: string;
  channel?: string;
}

export class ContextAssembler {
  // recency 状態：直近 window 回の「使ったアンカー集合 / モチーフ集合」を世代単位で保持する。
  private recentAnchors: string[][] = [];
  private recentMotifs: string[][] = [];
  // アンカーごとの最終使用世代（LRU 選択用。未使用は -1）。
  private lastUsedGen: Map<string, number> = new Map();
  private gen = 0;
  // 修辞構造の追跡：直近 publicText の冒頭／末尾／短句ヒット（-ism 鋳型化対策）。
  private recentOpenings: string[] = [];
  private recentClosings: string[] = [];
  private phraseHits = new Map<string, number>(); // phrase id → hit count (window 内累計)
  private phraseHitsPerGen: Array<Map<string, number>> = []; // window 管理用

  constructor(
    private readonly dossier: Dossier,
    private readonly facts: RetrievedFact[],
    private readonly channels: ChannelsConfig,
    private readonly diversity: DiversityConfig,
    private readonly framer?: Framer,
  ) {}

  async build(stimulus: Stimulus, opts: BuildOptions = {}): Promise<GenRequest> {
    // ルーティング・事実RAGは生 content で行う（アンカーIDは安全。Pass1 が見る本文だけ framed）。
    const routedAnchors = this.routeWithDiversity(stimulus.content);
    const facts = retrieveFacts(stimulus.content, routedAnchors, this.facts);
    const { channel, maxChars, note } = resolveChannel(this.channels, opts.channel);
    const taskHint = this.composeTaskHint(opts.taskHint);

    // 時代翻訳（period-framing）：現代ニュースのみ。生 stimulus は保持し、Pass1 は rendering を優先参照。
    let framed: GenRequest["framedStimulus"];
    if (this.framer && stimulus.kind === "news") {
      const f = await frameStimulus(this.framer.llm, this.framer.model, stimulus);
      if (f) framed = { rendering: f.rendering, ...(f.foreignTerms.length ? { foreignTerms: f.foreignTerms } : {}) };
    }

    const req: GenRequest = {
      stimulus,
      personaId: this.dossier.persona_id,
      facts,
      routedAnchors,
      outputBudget: { channel, maxChars, ...(note ? { note } : {}) },
      memory: [], // 将来のエピソード記憶（Phase 4）。今は空。
      // sourceAgentId / relationalContext / presentParticipants は Phase 3 予約。
    };
    if (framed) req.framedStimulus = framed;
    if (taskHint) req.taskHint = taskHint;
    // -ism 等の抽象的舶来思想語のときだけ、修辞構造の鋳型化対策を発動。具体題は自由度維持。
    if (detectAbstractIsm(stimulus.content)) {
      const sa = this.composeStructuralAvoidance();
      if (sa) req.structuralAvoidance = sa;
    }
    return req;
  }

  /**
   * 生成後に呼び、使用アンカー/モチーフを recency に記録する（runner が各件で呼ぶ）。
   * 検出したモチーフを返す（評価集計にも使える）。
   */
  recordUsage(publicText: string, anchorsUsed: string[]): { motifs: string[] } {
    const motifs = this.detectMotifs(publicText);
    if (!this.diversity.enabled) return { motifs };
    this.gen += 1;
    for (const a of anchorsUsed) this.lastUsedGen.set(a, this.gen);
    this.recentAnchors.push([...new Set(anchorsUsed)]);
    this.recentMotifs.push(motifs);
    // 修辞構造：開き／閉じ／フレーズヒットを記録（dossier.diversity 由来の窓で管理）。
    const d = this.dossier.diversity;
    const openChars = d.opening_chars;
    const closeChars = d.closing_chars;
    const compact = publicText.replace(/\s+/g, "");
    const opening = compact.slice(0, openChars);
    const closing = compact.length > closeChars ? compact.slice(-closeChars) : compact;
    this.recentOpenings.push(opening);
    this.recentClosings.push(closing);
    const thisGenHits = new Map<string, number>();
    for (const rp of d.recurring_phrases) {
      const count = rp.patterns.reduce((n, p) => (p && publicText.includes(p) ? n + 1 : n), 0);
      if (count > 0) thisGenHits.set(rp.id, count);
    }
    this.phraseHitsPerGen.push(thisGenHits);
    // window で古い世代を捨てる（anchors/motifs と同じ窓）。
    const w = this.diversity.recency_window;
    const wStructure = d.window_for_structure;
    while (this.recentAnchors.length > w) this.recentAnchors.shift();
    while (this.recentMotifs.length > w) this.recentMotifs.shift();
    while (this.recentOpenings.length > wStructure) this.recentOpenings.shift();
    while (this.recentClosings.length > wStructure) this.recentClosings.shift();
    while (this.phraseHitsPerGen.length > wStructure) this.phraseHitsPerGen.shift();
    // phraseHits を windowed 累計で再計算
    this.phraseHits.clear();
    for (const m of this.phraseHitsPerGen)
      for (const [id, c] of m) this.phraseHits.set(id, (this.phraseHits.get(id) ?? 0) + c);
    return { motifs };
  }

  /** 修辞構造の鋳型化対策：直近の開き／閉じ＋しきい値超過フレーズを集約して返す（無ければ undefined）。 */
  private composeStructuralAvoidance(): StructuralAvoidance | undefined {
    if (!this.diversity.enabled) return undefined;
    const recentOpenings = [...this.recentOpenings];
    const recentClosings = [...this.recentClosings];
    const avoidPhrases: string[] = [];
    for (const rp of this.dossier.diversity.recurring_phrases) {
      const count = this.phraseHits.get(rp.id) ?? 0;
      if (count >= rp.threshold) {
        // しきい値超過：当該パターンの代表（patterns[0]）と共通変種を避けるよう Pass2 に伝える。
        for (const p of rp.patterns) avoidPhrases.push(p);
      }
    }
    if (recentOpenings.length === 0 && recentClosings.length === 0 && avoidPhrases.length === 0) {
      return undefined;
    }
    return {
      recentOpenings,
      recentClosings,
      avoidPhrases,
      mandate:
        "直近の開き／閉じが提示された。今回は最低1つの構造要素（開き／中核比喩／閉じ）を必ず変えること。同じ三段（舶来名開き→中央批評→「半歩退いて」閉じ）に固まらない。dossier.rhetorical_structures から別の選択肢を取れ。",
    };
  }

  detectMotifs(text: string): string[] {
    const motifs = this.dossier.diversity.recurring_motifs;
    return motifs.filter((m) => m.length > 0 && text.includes(m));
  }

  // ── 内部 ──
  private recentAnchorSet(): Set<string> {
    return new Set(this.recentAnchors.flat());
  }
  private recentMotifSet(): Set<string> {
    return new Set(this.recentMotifs.flat());
  }

  /** キーワード一致をスコアし、直近使用アンカーを減点。一致が無ければ最も使っていないアンカーへ。 */
  private routeWithDiversity(stimulus: string): string[] {
    const scored = scoreAnchors(stimulus, this.dossier.worldview_anchors);
    const matched = scored.filter((s) => s.score > 0);

    if (!this.diversity.enabled) {
      return matched.slice(0, 2).map((s) => s.id);
    }

    const recent = this.recentAnchorSet();
    if (matched.length > 0) {
      // 直近使用は減点（新しいアンカーを優先）。同点はキーワード一致数で決まる。
      const ranked = [...matched].sort((a, b) => {
        const sa = a.score - (recent.has(a.id) ? 1.5 : 0);
        const sb = b.score - (recent.has(b.id) ? 1.5 : 0);
        return sb - sa;
      });
      return ranked.slice(0, 2).map((s) => s.id);
    }

    // 一致無し（事実質問・汎用問い等）：最も長く使っていないアンカーを1つ選び、持ち札を回す。
    const lru = [...this.dossier.worldview_anchors]
      .map((a) => ({ id: a.id, last: this.lastUsedGen.get(a.id) ?? -1 }))
      .sort((a, b) => a.last - b.last);
    return lru.length > 0 ? [lru[0]!.id] : [];
  }

  /** taskHint に「直近で使った語・挿話・アンカーを避けよ」という soft な多様化注記を足す。 */
  private composeTaskHint(base?: string): string | undefined {
    if (!this.diversity.enabled) return base;
    const motifs = [...this.recentMotifSet()];
    const anchors = [...this.recentAnchorSet()];
    if (motifs.length === 0 && anchors.length === 0) return base;

    const parts: string[] = [];
    if (motifs.length > 0) {
      parts.push(`直近で次の語・挿話を用いた：${motifs.join("、")}`);
    }
    if (anchors.length > 0) {
      parts.push(`直近のアンカー：${anchors.join("、")}`);
    }
    const variety = `（多様化：${parts.join(" ／ ")}。設問に直接必要でない限り、今回はこれらを避け、別の持ち札・別のアンカー・別の言い回しで語れ。）`;
    return base ? `${base}\n${variety}` : variety;
  }
}
