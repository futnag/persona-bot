/**
 * Killswitch ON。理由は --reason 引数で（任意）。
 *   npm run kill -- --reason "事故対応"
 */
import "dotenv/config";
import { createKillswitch } from "../src/safety/killswitch/index.js";
import { createAuditLog } from "../src/store/audit/index.js";

async function main(): Promise<void> {
  const i = process.argv.indexOf("--reason");
  const reason = i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : "CLI";
  const ks = createKillswitch();
  await ks.set(true, reason);
  console.log(`killswitch ON (${ks.label()}) reason=${reason}`);
  const audit = createAuditLog();
  await audit.append({ personaId: "soseki", phase: "killswitch", verdict: "on", summary: `CLI kill: ${reason}` });
  await audit.close();
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
