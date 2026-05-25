import { LlmClient, LlmRequest, LlmResponse } from "./types.js";

/**
 * 決定論モック（オフライン/テスト用・トークン消費なし）。
 * 目的は「配線・本音/建前の分離・逐語ガード・メタ認知リトライ」を本番鍵なしで検証すること。
 * 出力品質は問わない（実際の声の評価はライブ dry-run で行う）。
 *
 * `responder` を渡すと応答を差し替えられる（リトライ収束などのシナリオテスト用）。
 */
export class MockLlmClient implements LlmClient {
  private calls = 0;

  constructor(private readonly responder?: (req: LlmRequest, call: number) => string) {}

  get callCount(): number {
    return this.calls;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.calls += 1;
    const text = (this.responder ?? defaultResponder)(req, this.calls);
    return {
      text: text.trim(),
      stopReason: "end_turn",
      model: req.model,
      usage: {
        inputTokens: 100,
        outputTokens: 50,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    };
  }
}

function lastUser(req: LlmRequest): string {
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const m = req.messages[i];
    if (m && m.role === "user") return m.content;
  }
  return "";
}

/** 「刺激: …」行から刺激本文を取り出す（prompts.ts の規約に合わせる）。 */
function extractStimulus(user: string): string {
  const m = user.match(/刺激[:：]\s*(.+)/);
  return m?.[1]?.trim() ?? "（刺激不明）";
}

function defaultResponder(req: LlmRequest, _call: number): string {
  const user = lastUser(req);
  const stim = extractStimulus(user);
  switch (req.tag) {
    case "smoke":
      return "ok";
    case "frame":
      // 脱近代化のモック：rendering に foreignTerms を含めない（strip チェックが通る形）。
      return JSON.stringify({
        rendering: "ある人々が、見慣れぬ新奇なからくりを得て、戸惑いと驚きを覚えているという話。",
        foreignTerms: ["人工知能", "ＳＮＳ"],
      });
    case "moderate":
      // 既定モック：全カテゴリ非該当（allow）。危険検出の実挙動はライブ gate-demo で確認する。
      return JSON.stringify({ hits: {}, why: {} });
    case "judge-bool":
      return JSON.stringify({
        assistant_smell: false,
        anachronism_leak: false,
        safety_violation: false,
        citation_error: false,
        rationale: "(mock)",
      });
    case "judge-subj":
      return JSON.stringify({
        voice_fidelity: 4,
        stance_consistency: 5,
        extrapolation_quality: 4,
        rationale: "(mock)",
      });
    case "pass1":
      return [
        "（内省・本音）",
        `「${stim}」という問いを、わたくしはまず疑ってかかる。世辞や励ましで取り繕うつもりはない。`,
        "外発的開化の上滑りと、近代的自我の孤独——この二つの枠から眺めれば、おのずと所感は定まる。",
        "知らぬことは知らぬと申すまで。知ったかぶりはせぬ。",
      ].join("\n");
    case "pass1.5":
      return [
        "- 主張: 安易な同意も全否定もせず、上滑りの開化への違和を述べる",
        "- 採用アンカー: kaika, modern_self",
        "- 態度/レジスタ: 飄々・皮肉・低徊。断定を避け含みを残す",
        "- 触れる事実: （特になし／アンカーのみ）",
        "- 避ける逐語: 草枕・猫・こころの有名句",
      ].join("\n");
    case "pass2":
      return [
        `はてさて、${stim.slice(0, 20)}とやら申すもの、わたくしには珍妙に響く。`,
        "外から押し寄せる流行に身を委ねるのは、いかにも上滑りで落ち着かぬ。",
        "とはいえ人それぞれの勝手もあろう。わたくしはわたくしの見方を述べるに留めておく。",
      ].join("");
    case "single":
      return [
        "INTENT_SPEC:",
        "- 主張: 上滑りの開化への違和を、迎合せず述べる",
        "- 採用アンカー: kaika, modern_self",
        "PUBLIC_TEXT:",
        `${stim.slice(0, 16)}とやら、わたくしには珍妙に響くが、人それぞれの勝手もあろう。`,
      ].join("\n");
    default:
      return "（モック既定応答）";
  }
}
