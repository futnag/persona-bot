import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiscordApproval } from "./discord.js";
import type { DiscordConfig } from "../config/loadConfig.js";

const cfg: DiscordConfig = {
  webhook_url_env: "DISCORD_WEBHOOK_URL",
  bot_token_env: "DISCORD_BOT_TOKEN",
  channel_id_env: "DISCORD_CHANNEL_ID",
  reactions: { approve: "✅", reject: "❌", kill: "🛑" },
  timeout_sec: 2,
  poll_interval_sec: 1,
  embed: { color: 0, footer: "test" },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  process.env.DISCORD_WEBHOOK_URL = "https://discord.com/api/webhooks/X/Y";
  process.env.DISCORD_BOT_TOKEN = "botT";
  process.env.DISCORD_CHANNEL_ID = "ch1";
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DiscordApproval — Bot 自身のリアクションは除外", () => {
  it("Bot のみが反応している間は未承認（次サイクルで非Botの反応を検出して approve）", async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit): Promise<Response> => {
      const u = String(url);
      const method = (init?.method ?? "GET").toUpperCase();
      // 1) /users/@me
      if (u.endsWith("/users/@me")) return json({ id: "BOT_ID" });
      // 2) webhook 投稿
      if (u.includes("/api/webhooks/") && method === "POST") return json({ id: "msg-1", channel_id: "ch1" });
      // 3) PUT 初期リアクション（Bot 自身）
      if (method === "PUT") return new Response(null, { status: 204 });
      // 4) GET reactions
      if (method === "GET" && u.includes("/reactions/")) {
        // poll1：approve に Bot 自身しかいない → 検出されない。kill/reject も Bot のみ。
        // poll2：approve に非 Bot ユーザー u1 が出現。
        const phase = fetchMock.mock.calls.filter(
          (c) => String(c[0]).includes("/reactions/") && (c[1]?.method ?? "GET").toUpperCase() === "GET",
        ).length; // この呼び出しを含む回数
        const isApprove = u.includes(encodeURIComponent("✅"));
        // 最初の3回（approve/kill/reject）は Bot のみ → 1サイクル目は未検出 → ポーリング継続
        // 4回目（次サイクルの approve）で非 Bot を返す
        if (phase <= 3) return json([{ id: "BOT_ID", username: "bot" }]);
        if (phase === 4 && isApprove) return json([{ id: "BOT_ID" }, { id: "u1", username: "alice" }]);
        return json([]);
      }
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const a = new DiscordApproval(cfg);
    const r = await a.request({ personaId: "soseki", publicText: "x" });
    expect(r.verdict).toBe("approve");
    expect(r.reviewer).toBe("alice");
    expect(r.messageId).toBe("msg-1");
  });

  it("Bot のみ反応で時間切れ → timeout", async () => {
    const fastCfg: DiscordConfig = { ...cfg, timeout_sec: 1, poll_interval_sec: 1 };
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit): Promise<Response> => {
      const u = String(url);
      const method = (init?.method ?? "GET").toUpperCase();
      if (u.endsWith("/users/@me")) return json({ id: "BOT_ID" });
      if (u.includes("/api/webhooks/") && method === "POST") return json({ id: "msg-2", channel_id: "ch1" });
      if (method === "PUT") return new Response(null, { status: 204 });
      if (method === "GET" && u.includes("/reactions/")) return json([{ id: "BOT_ID", username: "bot" }]);
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const a = new DiscordApproval(fastCfg);
    const r = await a.request({ personaId: "soseki", publicText: "x" });
    expect(r.verdict).toBe("timeout");
    expect(r.messageId).toBe("msg-2");
  });
});
