import { readFileSync } from "node:fs";
import type { Stimulus } from "../../types.js";

/**
 * 簡易ニュース取得アダプタ（docs/01 §4 / docs/07 §5）。
 * MVP は最小：RSS/Atom を正規表現でパースして見出しを取り、`Stimulus(kind:"news")` に正規化する。
 * X API 課金は Phase 2 へ後ろ倒し。ここでは「投稿のための着火剤＝ニュース見出し」だけを扱う。
 * 取得失敗時は呼び出し側で同梱サンプル見出しにフォールバックできる。
 */
export interface NewsItem {
  title: string;
  link?: string;
  description?: string;
  pubDate?: string;
}

function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => {
      try {
        return String.fromCodePoint(Number(d));
      } catch {
        return "";
      }
    })
    .replace(/&amp;/g, "&");
}
const stripTags = (s: string): string => s.replace(/<[^>]+>/g, "").trim();

function tagText(block: string, name: string): string | undefined {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decodeEntities(m[1]!).trim() : undefined;
}

/** RSS2.0 の <item> / Atom の <entry> を最小パースして見出しを取り出す。 */
export function parseRss(xml: string, limit = 10): NewsItem[] {
  const blocks =
    xml.match(/<item[\s\S]*?<\/item>/gi) ?? xml.match(/<entry[\s\S]*?<\/entry>/gi) ?? [];
  const out: NewsItem[] = [];
  for (const b of blocks) {
    if (out.length >= limit) break;
    const title = tagText(b, "title");
    if (!title) continue;
    const item: NewsItem = { title: stripTags(title) };
    const link = tagText(b, "link");
    const description = tagText(b, "description") ?? tagText(b, "summary");
    const pubDate = tagText(b, "pubDate") ?? tagText(b, "updated") ?? tagText(b, "published");
    if (link) item.link = link;
    if (description) item.description = stripTags(description);
    if (pubDate) item.pubDate = pubDate;
    out.push(item);
  }
  return out;
}

function pickCharset(ct: string | null): string {
  const cs = (ct?.match(/charset=([\w-]+)/i)?.[1] ?? "utf-8").toLowerCase();
  if (/shift|sjis|windows-31j/.test(cs)) return "shift_jis";
  if (/euc-?jp/.test(cs)) return "euc-jp";
  return "utf-8";
}

export async function fetchRss(url: string, limit = 10): Promise<NewsItem[]> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: "follow" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const xml = new TextDecoder(pickCharset(res.headers.get("content-type"))).decode(bytes);
    return parseRss(xml, limit);
  } finally {
    clearTimeout(t);
  }
}

/** 見出しファイル（JSON）読込。配列 of string か {title,description?} を受ける。 */
export function loadHeadlinesFile(path: string): NewsItem[] {
  const data = JSON.parse(readFileSync(path, "utf8"));
  const arr: unknown[] = Array.isArray(data) ? data : ((data as { headlines?: unknown[] }).headlines ?? []);
  return arr.map((h) =>
    typeof h === "string" ? { title: h } : (h as NewsItem),
  );
}

export function newsItemToStimulus(it: NewsItem): Stimulus {
  const content =
    it.description && it.description.length > 0 ? `${it.title}。${it.description}` : it.title;
  let occurredAt = new Date().toISOString();
  if (it.pubDate) {
    const d = new Date(it.pubDate);
    if (!Number.isNaN(d.getTime())) occurredAt = d.toISOString();
  }
  const s: Stimulus = { kind: "news", content, occurredAt };
  if (it.link) s.source = it.link;
  return s;
}
