import type { IKillswitch } from "./types.js";
import { FileKillswitch } from "./local.js";

export type { IKillswitch } from "./types.js";
export { FileKillswitch } from "./local.js";

/** 既定はローカル（ファイル）実装。C 昇格時に SSM 実装へ差し替え。 */
export function createKillswitch(pathOverride?: string): IKillswitch {
  return new FileKillswitch(pathOverride);
}

/** テスト・モック用のインメモリ実装。 */
export class InMemoryKillswitch implements IKillswitch {
  private enabled = false;
  private _reason: string | undefined;
  async isEnabled(): Promise<boolean> {
    return this.enabled;
  }
  async set(enabled: boolean, reason?: string): Promise<void> {
    this.enabled = enabled;
    this._reason = enabled ? reason : undefined;
  }
  label(): string {
    return "mem:killswitch";
  }
  reason(): string | undefined {
    return this._reason;
  }
}
