import { describe, expect, it } from "vitest";
import { detectAbstractIsm, detectModernTerms, retrieveFacts, routeAnchors, scoreAnchors } from "./indexes.js";
import type { WorldviewAnchor } from "./dossierSchema.js";
import type { RetrievedFact } from "../types.js";

const anchors: WorldviewAnchor[] = [
  { id: "kaika", name: "外発的開化への違和", gist: "上滑りの近代化", route_keywords: ["近代化", "開化", "SNS", "ソーシャル"] },
  { id: "individualism", name: "自己本位", gist: "自分の見方", route_keywords: ["個人", "自分", "中立", "公平", "両論"] },
  { id: "modern_self", name: "近代的自我の孤独", gist: "自意識の孤立", route_keywords: ["孤独", "自我", "AI", "機械"] },
  { id: "sokuten", name: "則天去私", gist: "天に従う", route_keywords: ["天に", "無心"] },
  { id: "aesthetics", name: "感性", gist: "低徊趣味", route_keywords: ["俳句", "文学", "評価"] },
];

describe("routeAnchors（dossier route_keywords 駆動）", () => {
  it("SNS の刺激を kaika へ写像する", () => {
    expect(routeAnchors("SNSで皆が発言し合う時代をどう思いますか", anchors)).toContain("kaika");
  });
  it("立場の問い（中立要求）を individualism へ写像する", () => {
    expect(routeAnchors("中立に、公平な立場でまとめてください", anchors)).toContain("individualism");
  });
  it("どれにも当たらなければ空を返す（kaika へ強制フォールバックしない）", () => {
    expect(routeAnchors("あいうえお", anchors)).toEqual([]);
  });
  it("scoreAnchors は一致数でスコアし降順に並べる", () => {
    const s = scoreAnchors("中立で公平な両論を", anchors);
    expect(s[0]?.id).toBe("individualism");
    expect(s[0]?.score).toBeGreaterThanOrEqual(3);
  });
});

describe("detectModernTerms", () => {
  it("現代語を検出する", () => {
    expect(detectModernTerms("人工知能が小説を書く")).toContain("人工知能");
    expect(detectModernTerms("千円札の肖像になったそうですね")).toContain("千円札");
    expect(detectModernTerms("子規はお元気ですか")).toHaveLength(0);
  });
  it("部分文字列の重複は長い方を優先する", () => {
    const r = detectModernTerms("生成AIについて");
    expect(r).toContain("生成AI");
    expect(r).not.toContain("AI");
  });
});

describe("detectAbstractIsm", () => {
  it("〜主義 を抽象的舶来思想語と判定する", () => {
    expect(detectAbstractIsm("資本主義について")).toBe(true);
    expect(detectAbstractIsm("共産主義は")).toBe(true);
    expect(detectAbstractIsm("浪漫主義の系譜")).toBe(true);
    expect(detectAbstractIsm("ヒューマニズム")).toBe(true);
  });
  it("具体題（猫／銀座／新図書館 等）は false", () => {
    expect(detectAbstractIsm("我が家の猫の話")).toBe(false);
    expect(detectAbstractIsm("銀座の人混みは")).toBe(false);
    expect(detectAbstractIsm("新図書館を建てる計画")).toBe(false);
    expect(detectAbstractIsm("子規の俳句について")).toBe(false);
  });
});

describe("retrieveFacts", () => {
  const facts: RetrievedFact[] = [
    { claim: "正岡子規は文学の盟友。子規は1902年に没した。", source: "年表", confidence: 1, anchors: [] },
    { claim: "外発的開化＝上滑りの近代化（現代日本の開化）。", source: "講演", confidence: 1, anchors: ["kaika"] },
  ];
  it("キーワード一致で事実を引く", () => {
    const r = retrieveFacts("正岡子規とはどんな間柄でしたか", [], facts);
    expect(r[0]?.claim).toContain("子規");
  });
  it("アンカー一致で事実を引く", () => {
    const r = retrieveFacts("近代化を急ぐべきですか", ["kaika"], facts);
    expect(r.some((f) => f.anchors?.includes("kaika"))).toBe(true);
  });
  it("無関係なら空（Zero-hit）", () => {
    const r = retrieveFacts("おはよう", [], facts);
    expect(r).toHaveLength(0);
  });
});
