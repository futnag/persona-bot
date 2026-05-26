import "dotenv/config";
import { createKillswitch } from "../src/safety/killswitch/index.js";
import { createAuditLog } from "../src/store/audit/index.js";

async function main(): Promise<void> {
  const ks = createKillswitch();
  await ks.set(false);
  console.log(`killswitch OFF (${ks.label()})`);
  const audit = createAuditLog();
  await audit.append({ personaId: "soseki", phase: "killswitch", verdict: "off", summary: "CLI unkill" });
  await audit.close();
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
