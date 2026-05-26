import type { XConfig } from "../../../config/loadConfig.js";
import { XClient } from "./client.js";
import { MockXClient } from "./mock.js";
import type { IXClient } from "./types.js";

export type { IXClient, PostOptions, PostResult, ThreadResult } from "./types.js";
export { XClient } from "./client.js";
export { MockXClient, type MockScenario } from "./mock.js";

/** 設定の dryRun か、X 資格情報が無ければ MockXClient を返す。実投稿は明示的に dryRun:false かつ env 揃いの時のみ。 */
export function createXClient(cfg: XConfig, opts: { forceMock?: boolean } = {}): IXClient {
  const envOk =
    !!process.env[cfg.oauth.consumer_key_env] &&
    !!process.env[cfg.oauth.consumer_secret_env] &&
    !!process.env[cfg.oauth.access_token_env] &&
    !!process.env[cfg.oauth.access_secret_env];
  if (opts.forceMock || cfg.dryRun || !envOk) return new MockXClient();
  return new XClient(cfg);
}
