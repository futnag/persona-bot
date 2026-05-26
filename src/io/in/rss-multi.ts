import type { RssConfig } from "../../config/loadConfig.js";
import { fetchRss, type NewsItem } from "./news.js";

/**
 * config/rss.yaml 駆動の多フィード取得。avoid_keywords で政治・賭博等の偏重を除外。
 * 失敗フィードは警告にとどめ、他のフィードを続行（B phase の堅牢性）。
 */
export async function fetchProfile(cfg: RssConfig, profileName?: string): Promise<NewsItem[]> {
  const name = profileName ?? cfg.default_profile;
  const profile = cfg.profiles[name];
  if (!profile) throw new Error(`RSS プロファイル未定義: ${name}`);

  const items: NewsItem[] = [];
  for (const feed of profile.feeds) {
    try {
      const got = await fetchRss(feed.url, cfg.max_items_per_feed);
      for (const it of got) {
        const hay = `${it.title}\n${it.description ?? ""}`;
        if (profile.avoid_keywords.some((k) => k && hay.includes(k))) continue;
        items.push(it);
      }
    } catch (err) {
      console.warn(`[rss] ${feed.name} 取得失敗: ${(err as Error).message}`);
    }
  }
  return items;
}
