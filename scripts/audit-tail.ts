/**
 * 監査ログの末尾を表示。
 *   npm run audit -- --tail 50
 */
import "dotenv/config";
import { createAuditLog } from "../src/store/audit/index.js";

async function main(): Promise<void> {
  const i = process.argv.indexOf("--tail");
  const n = i >= 0 && process.argv[i + 1] ? Math.max(1, Number(process.argv[i + 1])) : 50;
  const log = createAuditLog();
  const rows = await log.tail(n);
  for (const e of rows) {
    const v = e.verdict ? `=${e.verdict}` : "";
    const post = e.postId ? ` post=${e.postId}` : "";
    console.log(`[${e.timestamp}] ${e.personaId} ${e.phase}${v}${post}  ${e.summary.replace(/\n/g, " ⏎ ")}`);
  }
  await log.close();
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
