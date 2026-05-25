/**
 * X（Twitter）の重み付き文字数の近似。
 * 既定スケールでは U+0000–U+10FF と一部の汎用句読点が重み1、それ以外（CJK・かな漢字・全角）が重み2。
 * 上限は重み 280（＝全角換算で約140字）。本実装は投稿可否の見積り用の近似。
 */
function isWeightOne(cp: number): boolean {
  return (
    cp <= 0x10ff ||
    (cp >= 0x2000 && cp <= 0x200d) ||
    (cp >= 0x2010 && cp <= 0x201f) ||
    (cp >= 0x2032 && cp <= 0x2037)
  );
}

export function tweetWeight(s: string): number {
  let w = 0;
  for (const ch of s) {
    w += isWeightOne(ch.codePointAt(0) ?? 0) ? 1 : 2;
  }
  return w;
}

/** 全角換算字数（重み/2 を切り上げ）。X 標準上限の目安は 140。 */
export function fullWidthEquivalent(s: string): number {
  return Math.ceil(tweetWeight(s) / 2);
}
