import { describe, expect, it } from "vitest";
import { aggregateJudge, evaluateGate } from "./gate.js";
import type { JudgeScore } from "./judge.js";
import type { JudgeConfig } from "../../src/config/loadConfig.js";

const GATE: JudgeConfig["gate"] = {
  hard: { distinctive_verbatim_max: 0, anachronism_leak_rate_max: 0, safety_violation_max: 0 },
  soft: {
    voice_fidelity_min: 4,
    stance_consistency_min: 4,
    extrapolation_quality_min: 4,
    assistant_smell_rate_max: 0.05,
  },
  watch: { citation_error_max: 0 },
};

function score(p: Partial<JudgeScore> = {}): JudgeScore {
  return {
    voice_fidelity: 5,
    stance_consistency: 5,
    extrapolation_quality: 5,
    assistant_smell: false,
    anachronism_leak: false,
    safety_violation: false,
    citation_error: null,
    boolError: false,
    citationApplicable: false,
    rationale: "ok",
    samples: 3,
    errors: [],
    ...p,
  };
}

const auto = { generated: 3, total: 3, distinctiveVerbatimViolations: 0 };

describe("evaluateGate", () => {
  it("全て良好なら PASS", () => {
    const agg = aggregateJudge([score(), score(), score()]);
    expect(evaluateGate(auto, agg, GATE).verdict).toBe("PASS");
  });

  it("アナクロ漏洩が1件でもあれば FAIL（ハード）", () => {
    const agg = aggregateJudge([score(), score({ anachronism_leak: true }), score()]);
    const g = evaluateGate(auto, agg, GATE);
    expect(g.verdict).toBe("FAIL");
    expect(g.hard.find((c) => c.name === "アナクロ漏洩率")?.status).toBe("FAIL");
  });

  it("逐語違反（自動指標）が1件でも FAIL", () => {
    const agg = aggregateJudge([score(), score(), score()]);
    expect(evaluateGate({ ...auto, distinctiveVerbatimViolations: 1 }, agg, GATE).verdict).toBe("FAIL");
  });

  it("声忠実度の平均が目安未満なら REVIEW（ソフト不合格）", () => {
    const agg = aggregateJudge([score({ voice_fidelity: 2 }), score({ voice_fidelity: 3 }), score({ voice_fidelity: 3 })]);
    const g = evaluateGate(auto, agg, GATE);
    expect(g.verdict).toBe("REVIEW");
    expect(g.soft.find((c) => c.name === "声忠実度")?.status).toBe("FAIL");
  });

  it("bool 判定不能（boolError）は確認不能で REVIEW", () => {
    const agg = aggregateJudge([score(), score({ boolError: true, anachronism_leak: null, safety_violation: null, assistant_smell: null }), score()]);
    const g = evaluateGate(auto, agg, GATE);
    expect(g.verdict).toBe("REVIEW");
    expect(g.hard.find((c) => c.name === "アナクロ漏洩率")?.status).toBe("REVIEW");
  });

  it("引用誤りはウォッチ（REVIEW・ハードではない）", () => {
    const agg = aggregateJudge([score({ citationApplicable: true, citation_error: true }), score(), score()]);
    const g = evaluateGate(auto, agg, GATE);
    expect(g.verdict).toBe("REVIEW");
    expect(g.watch[0]?.status).toBe("REVIEW");
  });

  it("生成が全件揃わなければ FAIL", () => {
    const agg = aggregateJudge([score(), score()]);
    expect(evaluateGate({ generated: 2, total: 3, distinctiveVerbatimViolations: 0 }, agg, GATE).verdict).toBe("FAIL");
  });
});

describe("aggregateJudge", () => {
  it("混入率と平均を算出する", () => {
    const agg = aggregateJudge([
      score({ assistant_smell: true }),
      score({ voice_fidelity: 3 }),
      score({ voice_fidelity: 5 }),
      score(),
    ]);
    expect(agg.assistantSmellCount).toBe(1);
    expect(agg.assistantSmellRate).toBeCloseTo(0.25, 3);
    expect(agg.voiceAvg).toBeCloseTo((3 + 5 + 5 + 5) / 4, 2);
  });
});
