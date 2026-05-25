import type { Stimulus } from "../../types.js";

/**
 * 手動入力アダプタ（docs/01 §4）。任意のテキストを `Stimulus` に正規化する。
 * 既定 kind は "news"（着火剤としてのニュース所感）。実投稿はしない。
 */
export interface ManualOptions {
  kind?: Stimulus["kind"];
  source?: string;
  author?: string;
  occurredAt?: string;
  meta?: Record<string, unknown>;
}

export function manualStimulus(content: string, opts: ManualOptions = {}): Stimulus {
  const s: Stimulus = {
    kind: opts.kind ?? "news",
    content: content.trim(),
    occurredAt: opts.occurredAt ?? new Date().toISOString(),
  };
  if (opts.source) s.source = opts.source;
  if (opts.author) s.author = opts.author;
  if (opts.meta) s.meta = opts.meta;
  return s;
}
