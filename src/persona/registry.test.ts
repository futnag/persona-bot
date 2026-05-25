import { describe, expect, it } from "vitest";
import { loadDossier } from "./registry.js";

describe("loadDossier", () => {
  it("漱石ドシエをロード・検証する", () => {
    const d = loadDossier("soseki");
    expect(d.persona_id).toBe("soseki");
    expect(d.rights.public_domain).toBe(true);
    expect(d.worldview_anchors.length).toBeGreaterThan(0);
    expect(d.epistemic_boundary.as_of).toBe("1916-12-09");
    expect(d.verbatim_blocklist.length).toBeGreaterThan(0);
  });

  it("存在しない人物は明示的に落ちる", () => {
    expect(() => loadDossier("does-not-exist")).toThrow();
  });
});
