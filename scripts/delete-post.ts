/**
 * 投稿事故対応：post_id を削除。実投稿用の X 資格情報が無ければエラー。
 *   npm run delete -- <postId>
 */
import "dotenv/config";
import { loadXConfig } from "../src/config/loadConfig.js";
import { createXClient } from "../src/io/out/x/index.js";
import { createAuditLog } from "../src/store/audit/index.js";

async function main(): Promise<void> {
  const postId = process.argv[2];
  if (!postId) {
    console.error("usage: npm run delete -- <postId>");
    process.exit(2);
  }
  const xCfg = loadXConfig();
  if (xCfg.dryRun) {
    console.warn("[delete] xConfig.dryRun=true：実削除しません（dryRun 経路）。");
  }
  const x = createXClient(xCfg);
  try {
    await x.delete(postId);
    console.log(`deleted ${postId}`);
    const audit = createAuditLog();
    await audit.append({ personaId: "soseki", phase: "delete", postId, summary: "manual delete via CLI", verdict: "ok" });
    await audit.close();
  } catch (err) {
    console.error("delete 失敗:", (err as Error).message);
    process.exitCode = 1;
  }
}
main();
