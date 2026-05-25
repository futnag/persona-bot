/**
 * LLM スモークテスト（docs/06 M0 受け入れ基準）。
 * 鍵があれば Anthropic 直で短い往復、無ければモックで配線のみ確認する。
 * 実行: npm run smoke
 */
import "dotenv/config";
import { loadConfig } from "../src/config/loadConfig.js";
import { AnthropicDirectClient, MockLlmClient } from "../src/llm/index.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const hasKey = !!process.env.ANTHROPIC_API_KEY;
  const client = hasKey ? new AnthropicDirectClient() : new MockLlmClient();

  console.log(`provider=${config.models.provider} model=${config.models.generation.model} mode=${hasKey ? "live" : "mock"}`);

  const res = await client.complete({
    model: config.models.generation.model,
    system: [{ text: "あなたは簡潔に答える助手。", cache: true }],
    messages: [{ role: "user", content: "「ok」とだけ返答してください。" }],
    maxTokens: 16,
    temperature: 0,
    tag: "smoke",
  });

  console.log("応答:", JSON.stringify(res.text));
  console.log("usage:", res.usage);
  if (!res.text) throw new Error("空応答（スモーク失敗）");
  console.log("スモーク成功。");
}

main().catch((err) => {
  console.error("スモーク失敗:", err);
  process.exitCode = 1;
});
