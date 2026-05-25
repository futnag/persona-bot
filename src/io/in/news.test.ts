import { describe, expect, it } from "vitest";
import { newsItemToStimulus, parseRss } from "./news.js";
import { manualStimulus } from "./manual.js";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Sample</title>
  <item>
    <title>人工知能が小説を書いた</title>
    <link>https://example.com/1</link>
    <description>大手の研究所が&lt;b&gt;新たな仕掛け&lt;/b&gt;を公開した。</description>
    <pubDate>Sat, 24 May 2025 10:00:00 GMT</pubDate>
  </item>
  <item>
    <title><![CDATA[交流サイトの規制を巡る議論]]></title>
    <link>https://example.com/2</link>
  </item>
</channel></rss>`;

describe("parseRss", () => {
  it("item を見出しに正規化する（CDATA・エンティティ・タグ除去）", () => {
    const items = parseRss(RSS, 10);
    expect(items).toHaveLength(2);
    expect(items[0]?.title).toBe("人工知能が小説を書いた");
    expect(items[0]?.description).toBe("大手の研究所が新たな仕掛けを公開した。");
    expect(items[0]?.link).toBe("https://example.com/1");
    expect(items[1]?.title).toBe("交流サイトの規制を巡る議論");
  });

  it("limit を尊重する", () => {
    expect(parseRss(RSS, 1)).toHaveLength(1);
  });
});

describe("newsItemToStimulus", () => {
  it("kind:news に正規化し、link を source にする", () => {
    const s = newsItemToStimulus({ title: "見出し", description: "本文", link: "https://x/9" });
    expect(s.kind).toBe("news");
    expect(s.content).toBe("見出し。本文");
    expect(s.source).toBe("https://x/9");
  });
});

describe("manualStimulus", () => {
  it("既定 kind は news、trim される", () => {
    const s = manualStimulus("  ある話題  ");
    expect(s.kind).toBe("news");
    expect(s.content).toBe("ある話題");
  });
});
