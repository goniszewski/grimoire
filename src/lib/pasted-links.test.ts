import { describe, expect, it } from "vitest";
import { parsePastedLinks } from "./pasted-links";

describe("parsePastedLinks", () => {
  it("skips the title lines Safari's Copy Links puts above each URL", () => {
    const pasted = [
      "Ports: every local server, in your Mac's menu bar",
      "https://example.com/ports",
      "",
      "GitHub",
      "https://github.com/",
    ].join("\r\n");
    expect(parsePastedLinks(pasted)).toEqual({
      links: ["https://example.com/ports", "https://github.com/"],
      skippedTitles: 2,
    });
  });

  it("keeps several URLs on one line and plain URL lists", () => {
    expect(parsePastedLinks("https://a.example https://b.example\nhttps://c.example").links).toEqual([
      "https://a.example",
      "https://b.example",
      "https://c.example",
    ]);
  });

  it("keeps entries that are not titles so they can be reported as invalid", () => {
    expect(parsePastedLinks("not-a-url").links).toEqual(["not-a-url"]);
    expect(parsePastedLinks("https://a.example\nexample.com").links).toEqual(["https://a.example", "example.com"]);
    expect(parsePastedLinks("ftp://a.example\nhttps://b.example").links).toEqual(["ftp://a.example", "https://b.example"]);
  });
});
