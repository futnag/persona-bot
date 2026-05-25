/**
 * 逐語ガード用コーパスの“ビルド時に一度だけ”の取得（docs/02 §4.2 / docs/03 §8）。
 *
 * これはランタイムの Web 検索ではない。漱石（1916没＝完全PD）の主要作本文を青空文庫から
 * ローカル保持し、逐語一致（distinctive n-gram）の照合専用に使う（生成RAGには渡さない）。
 *
 * 方針：
 *  - 著者ページ(person148)から作品カードを解決 → カードの XHTML 版本文を取得
 *  - Shift-JIS をデコードし、ルビ(<rt>/<rp> や 《》)・注記([＃…])・タグを除去
 *  - corpus/<slug>.txt に本文のみを保存（メタは <slug>.meta.json）
 *  - ネットワーク不通・404 等で取得できなくても、distinctive な有名句のシードは必ず書き出し、
 *    オフラインでもガードが機能する状態を保つ（＝安全側）。
 *
 * 実行: npm run fetch-corpus
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const CORPUS_DIR = resolve(process.cwd(), "assets", "persona", "soseki", "corpus");
const PERSON_URL = "https://www.aozora.gr.jp/index_pages/person148.html";
const FETCH_TIMEOUT_MS = 20_000;

interface Target {
  title: string;
  slug: string;
}
const TARGETS: Target[] = [
  { title: "吾輩は猫である", slug: "wagahai_wa_neko_de_aru" },
  { title: "こころ", slug: "kokoro" },
  { title: "草枕", slug: "kusamakura" },
  { title: "三四郎", slug: "sanshiro" },
  { title: "坊っちゃん", slug: "botchan" },
  { title: "それから", slug: "sorekara" },
  { title: "門", slug: "mon" },
];

// オフラインでも distinctive 逐語を必ず照合できるよう常に書き出すシード（PD・短い著名箇所）。
const SEED_FAMOUS = `山路を登りながら、こう考えた。智に働けば角が立つ。情に棹させば流される。意地を通せば窮屈だ。とかくに人の世は住みにくい。住みにくさが高じると、安い所へ引き越したくなる。
吾輩は猫である。名前はまだ無い。どこで生れたか頓と見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。
私はその人を常に先生と呼んでいた。だからここでもただ先生と書くだけで本名は打ち明けない。
精神的に向上心のないものは馬鹿だ。
ストレイ・シープ。迷える子。
`;

function pickCharset(headerCT: string | null, bytes: Uint8Array): string {
  // 1) HTTP ヘッダの charset
  let cs = headerCT?.match(/charset=([\w-]+)/i)?.[1];
  // 2) 無ければ先頭バイトの meta charset を覗く
  if (!cs) {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 2048));
    cs = head.match(/charset=["']?([\w-]+)/i)?.[1];
  }
  cs = (cs ?? "utf-8").toLowerCase();
  // 青空文庫は index/card=UTF-8、旧来の本文ファイル=Shift_JIS が混在する。
  if (/shift|sjis|x-sjis|ms_kanji|windows-31j/.test(cs)) return "shift_jis";
  if (/euc-?jp/.test(cs)) return "euc-jp";
  return "utf-8";
}

/** charset を自動判定して取得・デコードする（ページごとに UTF-8 / Shift-JIS が異なるため）。 */
async function fetchHtml(url: string): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: "follow" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    return new TextDecoder(pickCharset(res.headers.get("content-type"), bytes)).decode(bytes);
  } finally {
    clearTimeout(t);
  }
}

function resolveCards(personHtml: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /<a href="(\.\.\/cards\/000148\/card\d+\.html)">([^<]+)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(personHtml)) !== null) {
    const url = new URL(m[1]!, PERSON_URL).toString();
    map.set(m[2]!.trim(), url);
  }
  return map;
}

function findXhtmlLink(cardHtml: string, cardUrl: string): string | undefined {
  const m = cardHtml.match(/href="(\.?\/?files\/\d+_\d+\.html)"/);
  if (!m) return undefined;
  return new URL(m[1]!, cardUrl).toString();
}

function cleanBody(xhtml: string): string {
  let s = xhtml;
  const start = s.indexOf('<div class="main_text">');
  if (start >= 0) s = s.slice(start);
  // ルビ読みと括弧を除去（<rb> の本体は残す）
  s = s.replace(/<rp>[\s\S]*?<\/rp>/g, "");
  s = s.replace(/<rt>[\s\S]*?<\/rt>/g, "");
  // 残りのタグを除去
  s = s.replace(/<[^>]+>/g, "");
  // 注記・テキスト版ルビの除去
  s = s.replace(/［＃[^］]*］/g, "");
  s = s.replace(/《[^》]*》/g, "");
  s = s.replace(/｜/g, "");
  // HTML エンティティの最小デコード
  s = s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  // 空白整理
  s = s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .join("\n");
  return s.trim();
}

async function main(): Promise<void> {
  mkdirSync(CORPUS_DIR, { recursive: true });

  // シードは常に書き出す（オフラインでもガードが distinctive 逐語を捕捉できる）。
  writeFileSync(resolve(CORPUS_DIR, "_seed_famous_lines.txt"), SEED_FAMOUS, "utf8");
  console.log("seed: _seed_famous_lines.txt を書き出しました（常時）。");

  let cards: Map<string, string>;
  try {
    const personHtml = await fetchHtml(PERSON_URL);
    cards = resolveCards(personHtml);
    console.log(`著者ページから ${cards.size} 作品のカードを解決。`);
  } catch (err) {
    console.warn(
      `著者ページ取得に失敗（${(err as Error).message}）。シードのみで継続します。` +
        " オンライン環境で `npm run fetch-corpus` を再実行してください。",
    );
    return;
  }

  let ok = 0;
  const manifestWorks: Array<{
    title: string;
    slug: string;
    card: string | null;
    source_url: string;
    chars: number;
    fetchedAt: string;
  }> = [];

  for (const target of TARGETS) {
    try {
      const cardUrl =
        cards.get(target.title) ??
        [...cards.entries()].find(([t]) => t.includes(target.title))?.[1];
      if (!cardUrl) {
        console.warn(`  - ${target.title}: カード未解決（スキップ）`);
        continue;
      }
      const cardHtml = await fetchHtml(cardUrl);
      const fileUrl = findXhtmlLink(cardHtml, cardUrl);
      if (!fileUrl) {
        console.warn(`  - ${target.title}: XHTML リンク未検出（スキップ）`);
        continue;
      }
      const body = cleanBody(await fetchHtml(fileUrl));
      if (body.length < 200) {
        console.warn(`  - ${target.title}: 本文が短すぎる（取得失敗の疑い・スキップ）`);
        continue;
      }
      const card = cardUrl.match(/card(\d+)\.html/)?.[1] ?? null;
      const fetchedAt = new Date().toISOString();
      writeFileSync(resolve(CORPUS_DIR, `${target.slug}.txt`), body, "utf8");
      writeFileSync(
        resolve(CORPUS_DIR, `${target.slug}.meta.json`),
        JSON.stringify({ title: target.title, card, source: fileUrl, fetchedAt, chars: body.length }, null, 2),
        "utf8",
      );
      manifestWorks.push({ title: target.title, slug: target.slug, card, source_url: fileUrl, chars: body.length, fetchedAt });
      ok += 1;
      console.log(`  - ${target.title}: 取得 OK（${body.length} 字・card${card}）→ ${target.slug}.txt`);
    } catch (err) {
      console.warn(`  - ${target.title}: 取得失敗（${(err as Error).message}）`);
    }
  }

  // manifest はコミット対象（再現性確保）。本文 .txt / .meta.json は .gitignore。
  writeFileSync(
    resolve(CORPUS_DIR, "manifest.json"),
    JSON.stringify(
      {
        note: "逐語ガード用コーパスの取得元台帳。本文(.txt)は .gitignore。再取得は `npm run fetch-corpus`。",
        source: "青空文庫（aozora.gr.jp）",
        author_card: "000148",
        generatedAt: new Date().toISOString(),
        seed: { file: "_seed_famous_lines.txt", note: "オフライン用の distinctive 有名句シード（常時書出し）" },
        works: manifestWorks,
      },
      null,
      2,
    ),
    "utf8",
  );
  console.log(`完了：${ok}/${TARGETS.length} 作品を取得。manifest.json を更新（本文は .gitignore）。`);
}

main().catch((err) => {
  console.error("fetch-corpus でエラー:", err);
  process.exitCode = 1;
});
