import Anthropic from "@anthropic-ai/sdk";
import {
  LlmClient,
  LlmError,
  LlmRequest,
  LlmResponse,
  LlmSystemBlock,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = Number(process.env.LLM_READ_TIMEOUT ?? 120_000);
const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 800;

/** 429 / 5xx / タイムアウトはリトライ対象。それ以外（400 等）は即失敗。 */
function isRetryable(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  if (typeof status === "number") return status === 429 || status >= 500;
  // ネットワーク/タイムアウト系（status を持たない）はリトライ
  return true;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function toSystemParam(
  system: string | LlmSystemBlock[] | undefined,
): string | Anthropic.TextBlockParam[] | undefined {
  if (system === undefined) return undefined;
  if (typeof system === "string") return system;
  return system.map((b) => ({
    type: "text" as const,
    text: b.text,
    ...(b.cache ? { cache_control: { type: "ephemeral" as const } } : {}),
  }));
}

/**
 * 開発の主経路（Anthropic 直）。版固定モデル・prompt caching・拡張思考に対応。
 * リトライ/タイムアウト/例外は安全側（最終的に LlmError を投げ、呼び出し側は投稿しない）。
 */
/** 「temperature is deprecated for this model」系の 400 を判別する。 */
function isTemperatureRejected(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  const msg = String((err as { message?: string })?.message ?? "");
  return status === 400 && /temperature/i.test(msg);
}

export class AnthropicDirectClient implements LlmClient {
  private readonly client: Anthropic;
  /** temperature 非対応と判明したモデル版（version ごとにキャッシュ）。 */
  private readonly tempUnsupported = new Set<string>();

  constructor(apiKey?: string) {
    const key = apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!key) {
      throw new LlmError(
        "ANTHROPIC_API_KEY が未設定です（.env を参照）。安全側に倒して中止します。",
      );
    }
    // SDK 内蔵リトライは切り、本クラスで制御する（二重リトライ回避）。
    this.client = new Anthropic({ apiKey: key, maxRetries: 0 });
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const thinkingEnabled = req.thinking?.enabled === true;
    const budget = req.thinking?.budgetTokens ?? 4000;
    const maxTokens = Math.max(req.maxTokens ?? 2000, thinkingEnabled ? budget + 1024 : 0);

    const body: Anthropic.MessageCreateParamsNonStreaming = {
      model: req.model,
      max_tokens: maxTokens,
      messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
    };
    const system = toSystemParam(req.system);
    if (system !== undefined) body.system = system;
    if (thinkingEnabled) {
      // 拡張思考時は temperature=1 固定が要求されるため指定しない。
      body.thinking = { type: "enabled", budget_tokens: budget };
    } else if (req.temperature !== undefined && !this.tempUnsupported.has(req.model)) {
      // temperature を送る（judge の決定論化等）。非対応版は 400 を検知して外し、以後キャッシュ。
      body.temperature = req.temperature;
    }

    const timeout = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await this.createWithTempFallback(body, timeout);
        return this.parse(res, req.model);
      } catch (err) {
        lastErr = err;
        if (attempt < MAX_ATTEMPTS && isRetryable(err)) {
          await sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1));
          continue;
        }
        break;
      }
    }
    throw new LlmError(
      `Anthropic 呼び出しに失敗（${MAX_ATTEMPTS}回試行）。安全側に倒します。`,
      lastErr,
    );
  }

  /** temperature 非対応モデルは 400 を検知し、temperature を外して1度だけ再送（以後キャッシュ）。 */
  private async createWithTempFallback(
    body: Anthropic.MessageCreateParamsNonStreaming,
    timeout: number,
  ): Promise<Anthropic.Message> {
    try {
      return await this.client.messages.create(body, { timeout });
    } catch (err) {
      if (isTemperatureRejected(err) && body.temperature !== undefined) {
        this.tempUnsupported.add(body.model);
        delete body.temperature;
        return await this.client.messages.create(body, { timeout });
      }
      throw err;
    }
  }

  private parse(res: Anthropic.Message, model: string): LlmResponse {
    let text = "";
    let thinking = "";
    for (const block of res.content) {
      if (block.type === "text") text += block.text;
      else if (block.type === "thinking") thinking += block.thinking;
    }
    return {
      text: text.trim(),
      ...(thinking ? { thinking: thinking.trim() } : {}),
      stopReason: res.stop_reason,
      model,
      usage: {
        inputTokens: res.usage.input_tokens ?? 0,
        outputTokens: res.usage.output_tokens ?? 0,
        cacheReadInputTokens: res.usage.cache_read_input_tokens ?? 0,
        cacheCreationInputTokens: res.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }
}
