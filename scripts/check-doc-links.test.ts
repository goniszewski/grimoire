import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFile, extractLinks, headingSlugs } from "./check-doc-links";

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "doc-links-"));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), body);
  }
  return root;
}

describe("doc link check", () => {
  it("ignores code fences, code spans, and external links", () => {
    const links = extractLinks("[a](https://x.io) `[b](missing.md)`\n```\n[c](nope.md)\n```\n[d](ok.md)");
    expect(links).toEqual(["https://x.io", "ok.md"]);
  });

  it("slugs headings like GitHub, including duplicates", () => {
    expect([...headingSlugs("# Hello, World!\n## Hello, World!\n")]).toEqual(["hello-world", "hello-world-1"]);
  });

  it("strips ATX closing hashes but keeps hashes inside titles", () => {
    expect([...headingSlugs("## Title ##\n## C#\n")]).toEqual(["title", "c"]);
  });

  it("reports missing files and missing anchors", () => {
    const root = fixture({
      "README.md": "[ok](docs/a.md#intro) [bad](docs/missing.md) [anchor](docs/a.md#nope)",
      "docs/a.md": "# Intro\n",
    });
    const broken = checkFile(join(root, "README.md"), root);
    expect(broken.map((b) => b.link)).toEqual(["docs/missing.md", "docs/a.md#nope"]);
  });
});
