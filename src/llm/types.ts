/**
 * LLM アクセス層の抽象（docs/07_TECH_STACK_AND_INFRA.md §1.1）
 *
 * 経路（Anthropic直 / Bedrock / OpenRouter）は出力品質を変えない。
 * 品質を決めるのは「最良モデル × prompt caching・拡張思考 × バージョン固定」。
 * 実装はこの単一インターフェースの裏で差し替え可能にする。
 */

export interface LlmSystemBlock {
  text: string;
  /** true なら prompt caching の対象にする（dossier/system の大きな前置き）。 */
  cache?: boolean;
}

export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmRequest {
  /** 固定スナップショットのモデルID（版固定＝声のドリフト防止）。 */
  model: string;
  system?: string | LlmSystemBlock[];
  messages: LlmMessage[];
  maxTokens?: number;
  temperature?: number;
  /** 拡張思考。single_call モードや Pass1 の内省で使う。 */
  thinking?: { enabled: boolean; budgetTokens?: number };
  timeoutMs?: number;
  /** モック実装が「どのパスか」を判別するためのタグ（本番クライアントは無視）。 */
  tag?: string;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

export interface LlmResponse {
  text: string;
  /** 拡張思考の内容（あれば）。 */
  thinking?: string;
  stopReason?: string | null;
  usage: LlmUsage;
  model: string;
}

export interface LlmClient {
  complete(req: LlmRequest): Promise<LlmResponse>;
}

/** LLM 呼び出しが安全側に倒れた（リトライ尽き or 設定不備）ことを表す。 */
export class LlmError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "LlmError";
  }
}
