import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { IKillswitch } from "./types.js";

/**
 * ローカル killswitch：ファイルの存在で ON とする。
 * AWS 昇格時は SSM Parameter / DB 1行に差し替え（同一インターフェース）。
 */
export class FileKillswitch implements IKillswitch {
  private readonly path: string;
  constructor(pathOverride?: string) {
    this.path = resolve(process.cwd(), pathOverride ?? process.env.KILLSWITCH_PATH ?? ".killswitch");
  }
  async isEnabled(): Promise<boolean> {
    return existsSync(this.path);
  }
  async set(enabled: boolean, reason?: string): Promise<void> {
    if (enabled) {
      writeFileSync(this.path, `${new Date().toISOString()}  ${reason ?? "(no reason)"}\n`, "utf8");
    } else if (existsSync(this.path)) {
      unlinkSync(this.path);
    }
  }
  label(): string {
    return `file:${this.path}`;
  }
  /** 直近の理由（あれば）を返す。監査表示用。 */
  reason(): string | undefined {
    if (!existsSync(this.path)) return undefined;
    try {
      return readFileSync(this.path, "utf8").trim();
    } catch {
      return undefined;
    }
  }
}
