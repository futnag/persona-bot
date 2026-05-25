import type { PostIntent } from "../types.js";
import { fullWidthEquivalent } from "../util/textLength.js";

/**
 * 出力整形（docs/01 §3）。publicText → PostIntent（dry-run 既定・パロディ/再現ラベル付き）。
 * 長さがチャネル上限を超える場合のみ句点で分割しスレッド化（standard は基本単発）。
 */
export interface PostIntentOptions {
  maxChars?: number;
  labels?: string[];
  dryRun?: boolean;
}

function splitIntoSegments(text: string, maxFull: number): string[] {
  const sentences = text.split(/(?<=。)/).filter((s) => s.length > 0);
  const segs: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && fullWidthEquivalent(cur + s) > maxFull) {
      segs.push(cur);
      cur = s;
    } else {
      cur += s;
    }
  }
  if (cur) segs.push(cur);
  return segs.length ? segs : [text];
}

export function toPostIntent(publicText: string, opts: PostIntentOptions = {}): PostIntent {
  const maxChars = opts.maxChars ?? 140;
  const segments =
    fullWidthEquivalent(publicText) <= maxChars ? [publicText] : splitIntoSegments(publicText, maxChars);
  return {
    type: segments.length > 1 ? "thread" : "post",
    segments,
    labels: opts.labels ?? ["再現/シミュレーション"],
    dryRun: opts.dryRun ?? true,
  };
}
