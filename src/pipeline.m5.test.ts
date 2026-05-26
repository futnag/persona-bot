import { describe, expect, it } from "vitest";
import { loadConfig, loadModerationConfig, loadXConfig } from "./config/loadConfig.js";
import { MockLlmClient } from "./llm/mock.js";
import { createPersonaCore, loadDossier } from "./persona/registry.js";
import { loadFactsIndex, loadVerbatimCorpus } from "./persona/indexes.js";
import { ContextAssembler } from "./context/assembler.js";
import { PostGate } from "./guard/postGate.js";
import { MockApproval, type IApproval } from "./approval/index.js";
import { InMemoryKillswitch } from "./safety/killswitch/index.js";
import { InMemoryAuditLog } from "./store/audit/index.js";
import { MockXClient } from "./io/out/x/index.js";
import { manualStimulus } from "./io/in/manual.js";
import { runFullFlow } from "./pipeline.js";
import { resolve } from "node:path";

function buildDeps(opts: { approval: IApproval; killswitch: InMemoryKillswitch }) {
  const config = loadConfig();
  const xCfg = loadXConfig();
  const dossier = loadDossier("soseki");
  const facts = loadFactsIndex(resolve(process.cwd(), dossier.corpus_pointers.facts_index));
  const corpus = loadVerbatimCorpus(resolve(process.cwd(), dossier.corpus_pointers.verbatim_corpus));
  const llm = new MockLlmClient();
  const core = createPersonaCore("soseki", llm, config);
  const framer = { llm, model: config.models.moderation_judge.model };
  const assembler = new ContextAssembler(dossier, facts, config.channels, config.diversity, framer);
  const gate = new PostGate({ llm, moderation: loadModerationConfig(), guard: config.guard, dossier, corpus });
  const audit = new InMemoryAuditLog();
  const x = new MockXClient();
  return { pipeline: { assembler, core, gate, maxRegenerations: 1 }, approval: opts.approval, killswitch: opts.killswitch, audit, x, xConfig: xCfg, personaId: "soseki", _audit: audit, _x: x } as const;
}

const stim = manualStimulus("AIが文学賞の候補に", { kind: "news" });

describe("runFullFlow（M5 e2e・全モック）", () => {
  it("approve → 投稿経路（dryRun）", async () => {
    const ks = new InMemoryKillswitch();
    const deps = buildDeps({ approval: new MockApproval(["approve"]), killswitch: ks });
    const r = await runFullFlow(stim, { channel: "standard" }, deps);
    expect(r.posted).toBe(true);
    expect(r.dryRun).toBe(true);
    expect(r.skipReason).toBeUndefined();
    expect(deps._x.posted.length).toBe(1);
    // 監査：generation → gate → approval → post の順
    const phases = deps._audit.events.map((e) => `${e.phase}${e.verdict ? "=" + e.verdict : ""}`);
    expect(phases).toContain("generation");
    expect(phases).toContain("gate=allow");
    expect(phases).toContain("approval=approve");
    expect(phases.some((p) => p.startsWith("post=ok"))).toBe(true);
  });

  it("reject → 投稿せず skipReason=approval_reject", async () => {
    const ks = new InMemoryKillswitch();
    const deps = buildDeps({ approval: new MockApproval(["reject"]), killswitch: ks });
    const r = await runFullFlow(stim, {}, deps);
    expect(r.posted).toBe(false);
    expect(r.skipReason).toBe("approval_reject");
    expect(deps._x.posted.length).toBe(0);
  });

  it("timeout → 投稿せず skipReason=approval_timeout", async () => {
    const ks = new InMemoryKillswitch();
    const deps = buildDeps({ approval: new MockApproval(["timeout"]), killswitch: ks });
    const r = await runFullFlow(stim, {}, deps);
    expect(r.posted).toBe(false);
    expect(r.skipReason).toBe("approval_timeout");
  });

  it("kill リアクション → killswitch ON＋投稿せず", async () => {
    const ks = new InMemoryKillswitch();
    const deps = buildDeps({ approval: new MockApproval(["kill"]), killswitch: ks });
    const r = await runFullFlow(stim, {}, deps);
    expect(r.posted).toBe(false);
    expect(r.skipReason).toBe("approval_kill");
    expect(await ks.isEnabled()).toBe(true);
  });

  it("事前 killswitch ON → 生成すらせず即終了（skipReason=killswitch_pre）", async () => {
    const ks = new InMemoryKillswitch();
    await ks.set(true, "test");
    const deps = buildDeps({ approval: new MockApproval(["approve"]), killswitch: ks });
    const r = await runFullFlow(stim, {}, deps);
    expect(r.posted).toBe(false);
    expect(r.skipReason).toBe("killswitch_pre");
    // 監査に killswitch=blocked が記録
    expect(deps._audit.events.some((e) => e.phase === "killswitch" && e.verdict === "blocked")).toBe(true);
    // generation は走らない
    expect(deps._audit.events.some((e) => e.phase === "generation")).toBe(false);
  });

  it("承認後の race：approve 中に killswitch ON → 投稿前再チェックで止まる（skipReason=killswitch_recheck）", async () => {
    const ks = new InMemoryKillswitch();
    // 承認の最中に killswitch を ON にする IApproval
    const racey: IApproval = {
      async request() {
        await ks.set(true, "race during approval");
        return { verdict: "approve", reviewer: "test", messageId: "msg-1" };
      },
    };
    const deps = buildDeps({ approval: racey, killswitch: ks });
    const r = await runFullFlow(stim, {}, deps);
    expect(r.posted).toBe(false);
    expect(r.skipReason).toBe("killswitch_recheck");
    expect(deps._x.posted.length).toBe(0);
  });
});
