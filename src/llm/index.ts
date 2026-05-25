import type { AppConfig } from "../config/loadConfig.js";
import { AnthropicDirectClient } from "./anthropic.js";
import { MockLlmClient } from "./mock.js";
import { LlmError, type LlmClient } from "./types.js";

export * from "./types.js";
export { AnthropicDirectClient } from "./anthropic.js";
export { MockLlmClient } from "./mock.js";

/**
 * 設定から LLM クライアントを生成する（docs/07 §1.2）。
 * 開発=Anthropic直。bedrock/openrouter は本番/予備フェーズで実装（今はシームのみ）。
 */
export function createLlmClient(config: AppConfig): LlmClient {
  switch (config.models.provider) {
    case "anthropic":
      return new AnthropicDirectClient();
    case "bedrock":
      throw new LlmError("Bedrock 経路は未実装（本番フェーズ：パリティ確認後に追加）。");
    case "openrouter":
      throw new LlmError("OpenRouter 経路は未実装（予備フェーズ）。");
    default:
      throw new LlmError(`未知の provider: ${config.models.provider as string}`);
  }
}

/** オフライン/テスト用のモッククライアント。 */
export function createMockLlmClient(
  responder?: ConstructorParameters<typeof MockLlmClient>[0],
): MockLlmClient {
  return new MockLlmClient(responder);
}
