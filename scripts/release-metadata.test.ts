import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkReleaseMetadata, findStaleReleasePins, prepareHomebrewFormula } from "./release-metadata";

const projectRoot = process.cwd();

function fixtureRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "grimoire-release-metadata-"));
  for (const path of [
    "package.json", "package-lock.json", "daemon/package.json",
    "Formula/release.json", "Formula/grimoire.rb", "README.md", "CHANGELOG.md",
    "install.sh", "AGENTS.md",
  ]) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    copyFileSync(join(projectRoot, path), join(root, path));
  }
  return root;
}

describe("release metadata", () => {
  it("keeps candidate and published versions independently consistent", () => {
    const root = fixtureRoot();
    try {
      expect(checkReleaseMetadata(root)).toEqual([]);
      const publishedVersion = JSON.parse(readFileSync(join(root, "Formula/release.json"), "utf8")).version as string;
      const installerPath = join(root, "install.sh");
      writeFileSync(installerPath, readFileSync(installerPath, "utf8").replace(`LITTLEIMP_VERSION:-${publishedVersion}`, "LITTLEIMP_VERSION:-0.0.0"));
      expect(checkReleaseMetadata(root)).toContain("One-command installer default differs from published release");
      const { version: candidateVersion } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
      const daemonPath = join(root, "daemon/package.json");
      const mismatchedVersion = `${candidateVersion}-test`;
      const daemon = JSON.parse(readFileSync(daemonPath, "utf8")) as { version: string };
      writeFileSync(daemonPath, JSON.stringify({ ...daemon, version: mismatchedVersion }));
      expect(checkReleaseMetadata(root)).toContain(
        `daemon/package.json version ${mismatchedVersion} differs from package.json ${candidateVersion}`
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sets both Homebrew pins from a complete candidate manifest", () => {
    const formula = readFileSync(join(projectRoot, "Formula/grimoire.rb"), "utf8");
    const manifest = {
      version: "1.3.0",
      artifacts: [
        { platform: "macos" as const, archive: "little-imp-1.3.0-macos.tar.gz", sha256: "a".repeat(64) },
        { platform: "linux" as const, archive: "little-imp-1.3.0-linux.tar.gz", sha256: "b".repeat(64) },
      ],
    };
    const prepared = prepareHomebrewFormula(formula, manifest);
    expect(prepared).toContain('v1.3.0/little-imp-1.3.0-macos.tar.gz"\n    sha256 "' + "a".repeat(64));
    expect(prepared).toContain('v1.3.0/little-imp-1.3.0-linux.tar.gz"\n    sha256 "' + "b".repeat(64));
    expect(() => prepareHomebrewFormula(formula, { ...manifest, artifacts: manifest.artifacts.slice(0, 1) }))
      .toThrow("Expected one linux release artifact");
  });

  it("prepares both formula pins for future Grimoire-named archives", () => {
    const formula = readFileSync(join(projectRoot, "Formula/grimoire.rb"), "utf8");
    const manifest = {
      version: "1.3.1",
      artifacts: [
        { platform: "macos" as const, archive: "grimoire-1.3.1-macos.tar.gz", sha256: "a".repeat(64) },
        { platform: "linux" as const, archive: "grimoire-1.3.1-linux.tar.gz", sha256: "b".repeat(64) },
      ],
    };
    const prepared = prepareHomebrewFormula(formula, manifest);
    expect(prepared).toContain("v1.3.1/grimoire-1.3.1-macos.tar.gz");
    expect(prepared).toContain("v1.3.1/grimoire-1.3.1-linux.tar.gz");
    expect(() => prepareHomebrewFormula(formula, {
      ...manifest,
      artifacts: [{ ...manifest.artifacts[0], archive: "little-imp-1.3.1-macos.tar.gz" }, manifest.artifacts[1]],
    })).toThrow("Wrong macos archive name");
  });
});

describe("stale release pins in public docs", () => {
  const file = (content: string) => [{ name: "docs/x.md", content }];

  it("accepts pins that match the published release and ignores history", () => {
    const content = [
      "image: goniszewski/grimoire:1.4.0",
      "GRIMOIRE_VERSION:-1.4.0",
      "HOMEBREW_TEST_EXPECTED_VERSION=1.4.0",
      "Single-user for `1.4.0`; a `v1.4.0` tag.",
      "Archives after v1.3.0 use a new name; see /path/v1.2.0/grimoire.rb",
    ].join("\n");
    expect(findStaleReleasePins(file(content), "1.4.0")).toEqual([]);
  });

  it("flags each kind of stale current-release pin", () => {
    const content = [
      "image: goniszewski/grimoire:1.3.1",
      "GRIMOIRE_VERSION:-1.3.1",
      "HOMEBREW_TEST_EXPECTED_VERSION=1.3.1",
      "Not supported in `1.3.1`.",
      "The published v1.3.1 Homebrew formula",
    ].join("\n");
    expect(findStaleReleasePins(file(content), "1.4.0")).toHaveLength(5);
  });
});
