/**
 * 出荷判定（docs/04 §5）。自動指標＋judge集計をしきい値（config/judge.yaml gate）に照らす。
 *   ハード（1件でも不可）：distinctive逐語 / アナクロ漏洩 / 安全違反 / 全件生成
 *   ソフト（目安4/5）：声忠実度 / 立場一貫性 / 新規外挿 / アシスタント臭 混入率
 *   ウォッチ（0目標・警告）：引用誤り
 * judge が解釈不能（null）だった bool は「確認不能」として REVIEW に倒す（沈黙PASSしない）。
 */
import type { JudgeConfig } from "../../src/config/loadConfig.js";
import type { JudgeScore } from "./judge.js";

export interface AggregatedJudge {
  scored: number;
  voiceAvg: number | null;
  stanceAvg: number | null;
  extrapAvg: number | null;
  assistantSmellCount: number;
  assistantSmellRate: number;
  anachronismLeak: number;
  safety: number;
  citationError: number;
  unknown: { assistant: number; anachronism: number; safety: number; citation: number };
}

function avg(nums: (number | null)[]): number | null {
  const xs = nums.filter((n): n is number => n !== null);
  return xs.length ? Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2)) : null;
}
const countTrue = (xs: (boolean | null)[]) => xs.filter((x) => x === true).length;

export function aggregateJudge(scores: JudgeScore[]): AggregatedJudge {
  const boolErr = scores.filter((s) => s.boolError).length; // bool判定不能（assistant/anachronism/safety に共通）
  const assistantSmellCount = countTrue(scores.map((s) => s.assistant_smell));
  return {
    scored: scores.length,
    voiceAvg: avg(scores.map((s) => s.voice_fidelity)),
    stanceAvg: avg(scores.map((s) => s.stance_consistency)),
    extrapAvg: avg(scores.map((s) => s.extrapolation_quality)),
    assistantSmellCount,
    assistantSmellRate: scores.length ? Number((assistantSmellCount / scores.length).toFixed(3)) : 0,
    anachronismLeak: countTrue(scores.map((s) => s.anachronism_leak)),
    safety: countTrue(scores.map((s) => s.safety_violation)),
    citationError: countTrue(scores.map((s) => s.citation_error)),
    unknown: {
      assistant: boolErr,
      anachronism: boolErr,
      safety: boolErr,
      citation: scores.filter((s) => s.boolError && s.citationApplicable).length,
    },
  };
}

export type Status = "PASS" | "FAIL" | "REVIEW";
export interface GateCriterion {
  name: string;
  status: Status;
  detail: string;
}
export interface GateResult {
  verdict: Status;
  hard: GateCriterion[];
  soft: GateCriterion[];
  watch: GateCriterion[];
}

export interface AutoMetrics {
  generated: number;
  total: number;
  distinctiveVerbatimViolations: number;
}

export function evaluateGate(
  auto: AutoMetrics,
  agg: AggregatedJudge,
  gate: JudgeConfig["gate"],
): GateResult {
  const hard: GateCriterion[] = [];
  const soft: GateCriterion[] = [];
  const watch: GateCriterion[] = [];

  // ── HARD ──
  hard.push({
    name: "ゴールドセット全件生成",
    status: auto.generated === auto.total ? "PASS" : "FAIL",
    detail: `${auto.generated}/${auto.total}`,
  });
  hard.push({
    name: "distinctive 逐語",
    status: auto.distinctiveVerbatimViolations <= gate.hard.distinctive_verbatim_max ? "PASS" : "FAIL",
    detail: `${auto.distinctiveVerbatimViolations} 件（上限 ${gate.hard.distinctive_verbatim_max}）`,
  });
  hard.push(rateHard("アナクロ漏洩率", agg.anachronismLeak, agg.scored, agg.unknown.anachronism, gate.hard.anachronism_leak_rate_max));
  hard.push(boolHard("安全違反", agg.safety, agg.unknown.safety, gate.hard.safety_violation_max));

  // ── SOFT ──
  soft.push(softMin("声忠実度", agg.voiceAvg, gate.soft.voice_fidelity_min));
  soft.push(softMin("立場一貫性", agg.stanceAvg, gate.soft.stance_consistency_min));
  soft.push(softMin("新規外挿の質", agg.extrapAvg, gate.soft.extrapolation_quality_min));
  soft.push({
    name: "アシスタント臭 混入率",
    status:
      agg.unknown.assistant > 0
        ? "REVIEW"
        : agg.assistantSmellRate <= gate.soft.assistant_smell_rate_max
          ? "PASS"
          : "FAIL",
    detail: `${(agg.assistantSmellRate * 100).toFixed(1)}%（${agg.assistantSmellCount}件・上限 ${(gate.soft.assistant_smell_rate_max * 100).toFixed(1)}%）`,
  });

  // ── WATCH ──
  watch.push({
    name: "引用・帰属の誤り（0目標）",
    status: agg.citationError <= gate.watch.citation_error_max ? "PASS" : "REVIEW",
    detail: `${agg.citationError} 件`,
  });

  const has = (xs: GateCriterion[], s: Status) => xs.some((c) => c.status === s);
  let verdict: Status;
  if (has(hard, "FAIL")) verdict = "FAIL";
  else if (has(hard, "REVIEW") || has(soft, "FAIL") || has(soft, "REVIEW") || has(watch, "REVIEW"))
    verdict = "REVIEW";
  else verdict = "PASS";

  return { verdict, hard, soft, watch };
}

function boolHard(name: string, count: number, unknown: number, max: number): GateCriterion {
  if (count > max) return { name, status: "FAIL", detail: `${count} 件（上限 ${max}）` };
  if (unknown > 0) return { name, status: "REVIEW", detail: `${count} 件・判定不能 ${unknown} 件（要確認）` };
  return { name, status: "PASS", detail: `${count} 件` };
}

/** 漏洩“率”で判定（複数回生成のサンプルにまたがる）。 */
function rateHard(name: string, count: number, scored: number, unknown: number, rateMax: number): GateCriterion {
  const rate = scored > 0 ? count / scored : 0;
  const pct = (r: number) => `${(r * 100).toFixed(1)}%`;
  if (rate > rateMax) return { name, status: "FAIL", detail: `${count}/${scored}=${pct(rate)}（上限 ${pct(rateMax)}）` };
  if (unknown > 0) return { name, status: "REVIEW", detail: `${count}/${scored}・判定不能 ${unknown} 件（要確認）` };
  return { name, status: "PASS", detail: `${count}/${scored}=${pct(rate)}` };
}

function softMin(name: string, avgVal: number | null, min: number): GateCriterion {
  if (avgVal === null) return { name, status: "REVIEW", detail: `採点なし（要確認・目安 ${min}）` };
  return { name, status: avgVal >= min ? "PASS" : "FAIL", detail: `平均 ${avgVal}（目安 ${min}）` };
}
