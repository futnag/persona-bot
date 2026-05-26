import type { DiscordConfig } from "../config/loadConfig.js";
import type { IDiscordNotifier } from "../store/audit/index.js";
import type { ApprovalRequest, ApprovalResult, IApproval } from "./types.js";

/**
 * Discord 承認（webhook で候補を投稿 → Bot が ✅❌🛑 初期付与 → REST ポーリングで他ユーザーの反応を検出）。
 * - webhook はメッセージ投稿のみ。リアクション読取/付与には Bot Token が必要。
 * - ポーリング判定で **Bot 自身のリアクションは必ず除外**（reaction.users から Bot ID を除く）。
 * - 1 時間で自動 skip（reject 相当ではなく timeout として返す）。
 */
const API = "https://discord.com/api/v10";

interface DiscordEnv {
  webhookUrl: string;
  botToken: string;
  channelId: string;
}

function readEnv(cfg: DiscordConfig): DiscordEnv {
  const webhookUrl = process.env[cfg.webhook_url_env];
  const botToken = process.env[cfg.bot_token_env];
  const channelId = process.env[cfg.channel_id_env];
  if (!webhookUrl || !botToken || !channelId) {
    throw new Error(
      `Discord 設定不足（env 未設定）: ${cfg.webhook_url_env} / ${cfg.bot_token_env} / ${cfg.channel_id_env}`,
    );
  }
  return { webhookUrl, botToken, channelId };
}

async function botFetch(path: string, init: RequestInit, botToken: string): Promise<Response> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bot ${botToken}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  return res;
}

/** Bot 自身のユーザー ID をキャッシュ取得（リアクション除外に使う）。 */
async function fetchBotUserId(botToken: string): Promise<string> {
  const r = await botFetch("/users/@me", { method: "GET" }, botToken);
  if (!r.ok) throw new Error(`Discord /users/@me 失敗: HTTP ${r.status}`);
  const j = (await r.json()) as { id: string };
  return j.id;
}

function buildEmbed(cfg: DiscordConfig, req: ApprovalRequest): unknown {
  const fields: Array<{ name: string; value: string; inline?: boolean }> = [];
  if (req.stimulus) fields.push({ name: "刺激", value: req.stimulus.slice(0, 1024) });
  if (req.source) fields.push({ name: "出典", value: req.source.slice(0, 1024) });
  if (req.gateRationale) fields.push({ name: "ゲート判定", value: req.gateRationale.slice(0, 1024) });
  if (req.labels?.length) fields.push({ name: "ラベル", value: req.labels.join(" / ") });
  fields.push({
    name: "承認",
    value: `${cfg.reactions.approve} 承認  /  ${cfg.reactions.reject} 却下  /  ${cfg.reactions.kill} killswitch ON`,
  });
  return {
    embeds: [
      {
        title: `候補：${req.personaId}`,
        description: req.publicText.slice(0, 4000),
        color: cfg.embed.color,
        fields,
        footer: { text: cfg.embed.footer },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

async function postWebhook(webhookUrl: string, body: unknown): Promise<{ id: string; channel_id: string }> {
  const sep = webhookUrl.includes("?") ? "&" : "?";
  const url = `${webhookUrl}${sep}wait=true`;
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Discord webhook 失敗: HTTP ${r.status} ${await r.text().catch(() => "")}`);
  return (await r.json()) as { id: string; channel_id: string };
}

async function reactAs(botToken: string, channelId: string, messageId: string, emoji: string): Promise<void> {
  const path = `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`;
  const r = await botFetch(path, { method: "PUT" }, botToken);
  if (!r.ok && r.status !== 200 && r.status !== 204) {
    // 失敗は致命でない（手動でリアクションも可）：警告のみ
    console.warn(`Discord reaction 失敗 ${emoji}: HTTP ${r.status}`);
  }
}

async function listReactionUsers(
  botToken: string,
  channelId: string,
  messageId: string,
  emoji: string,
): Promise<{ id: string; username?: string }[]> {
  const path = `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}?limit=20`;
  const r = await botFetch(path, { method: "GET" }, botToken);
  if (!r.ok) return [];
  return (await r.json()) as { id: string; username?: string }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class DiscordApproval implements IApproval {
  constructor(private readonly cfg: DiscordConfig) {}

  async request(req: ApprovalRequest): Promise<ApprovalResult> {
    const env = readEnv(this.cfg);

    // 1) Bot 自身の ID を取得（リアクション除外用）
    const botId = await fetchBotUserId(env.botToken);

    // 2) webhook で候補を投稿（?wait=true で message_id を取得）
    const msg = await postWebhook(env.webhookUrl, buildEmbed(this.cfg, req));
    const messageId = msg.id;
    const channelId = msg.channel_id ?? env.channelId;

    // 3) Bot が ✅❌🛑 を初期付与（ユーザーがクリックしやすくする）
    const emojis = [this.cfg.reactions.approve, this.cfg.reactions.reject, this.cfg.reactions.kill];
    for (const e of emojis) await reactAs(env.botToken, channelId, messageId, e);

    // 4) ポーリング：Bot 以外のリアクションを検出
    const deadline = Date.now() + this.cfg.timeout_sec * 1000;
    while (Date.now() < deadline) {
      for (const [verdict, emoji] of [
        ["approve", this.cfg.reactions.approve] as const,
        ["kill", this.cfg.reactions.kill] as const,
        ["reject", this.cfg.reactions.reject] as const,
      ]) {
        const users = await listReactionUsers(env.botToken, channelId, messageId, emoji);
        const non自分 = users.filter((u) => u.id !== botId);
        if (non自分.length > 0) {
          const reviewer = non自分[0]!.username ?? non自分[0]!.id;
          return { verdict, reviewer, messageId };
        }
      }
      await sleep(this.cfg.poll_interval_sec * 1000);
    }
    return { verdict: "timeout", messageId, reason: `timeout ${this.cfg.timeout_sec}s` };
  }
}

/** 監査ミラー用：Discord webhook へ単純なテキスト送信。 */
export class DiscordWebhookNotifier implements IDiscordNotifier {
  constructor(private readonly webhookUrl: string) {}
  async send(text: string): Promise<void> {
    const r = await fetch(this.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text.slice(0, 1900) }),
    });
    if (!r.ok) throw new Error(`Discord mirror 失敗: HTTP ${r.status}`);
  }
}
