/**
 * Killswitch（docs/05 §7・docs/06 M5）。
 * 全投稿前に必ず参照し、有効なら投稿せず audit に記録＋Discord 通知。
 * インターフェース抽象で C 昇格時に AWS SSM 等へ差替可能。
 */
export interface IKillswitch {
  /** 現在 ON か（投稿を止めるべきか）。 */
  isEnabled(): Promise<boolean>;
  /** ON/OFF を切替。 */
  set(enabled: boolean, reason?: string): Promise<void>;
  /** 表示用の識別子（"file:.killswitch" 等）。監査に記録するためのラベル。 */
  label(): string;
}
