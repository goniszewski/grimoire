import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  archiveRootDirectoryNameFromEntries,
  backupNameFromPath,
  defaultPublishedReleaseBaseUrl,
  detectReleasePlatform,
  downloadPublishedReleaseArtifact,
  releaseArchiveName,
  runCommandCapture,
  type SignatureRunner,
} from "./installed-app-smoke";

const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as {
  scripts?: Record<string, string>;
};
const smokeRunner = readFileSync("scripts/installed-app-smoke.ts", "utf8");

function sha256(path: string): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(path));
  return hash.digest("hex");
}

function fetchFromReleaseDir(releaseDir: string): typeof fetch {
  return async (url) => {
    const fileName = new URL(String(url)).pathname.split("/").pop();
    if (!fileName) return new Response("missing", { status: 404 });
    const path = join(releaseDir, fileName);
    if (!existsSync(path)) return new Response("missing", { status: 404 });
    return new Response(readFileSync(path));
  };
}

const PINNED = "DB04AD8F2F2CB7753F0DFA3FED72EFB58D928945";

describe("installed-app smoke suite", () => {
  it("exposes a repeatable installed-artifact smoke command", () => {
    expect(packageJson.scripts?.["test:e2e:installed"]).toBe(
      "bun run scripts/installed-app-smoke.ts"
    );
    expect(packageJson.scripts?.["test:e2e:installed:published"]).toBe(
      "bun run scripts/installed-app-smoke.ts --source published --require-signature"
    );
  });

  it("selects the packaged archive for the current operating system", () => {
    expect(detectReleasePlatform("darwin")).toBe("macos");
    expect(detectReleasePlatform("linux")).toBe("linux");
    expect(() => detectReleasePlatform("win32")).toThrow("Unsupported installed-app smoke platform");
    expect(releaseArchiveName("0.1.0-beta", "linux")).toBe("little-imp-0.1.0-beta-linux.tar.gz");
    expect(releaseArchiveName("0.1.0-beta", "macos")).toBe("little-imp-0.1.0-beta-macos.tar.gz");
    expect(releaseArchiveName("1.3.0", "macos")).toBe("little-imp-1.3.0-macos.tar.gz");
    expect(releaseArchiveName("1.3.1", "macos")).toBe("grimoire-1.3.1-macos.tar.gz");
    expect(defaultPublishedReleaseBaseUrl("0.1.0-beta")).toBe(
      "https://github.com/goniszewski/grimoire/releases/download/v0.1.0-beta"
    );
    expect(() => defaultPublishedReleaseBaseUrl("../0.1.0-beta")).toThrow(
      "Release version contains unsupported characters"
    );
  });

  it("downloads and verifies published release artifacts before running the smoke", async () => {
    const version = "1.3.1";
    const platform = "linux";
    const archiveName = releaseArchiveName(version, platform);
    const releaseDir = mkdtempSync(join(tmpdir(), "little-imp-published-release-"));
    const downloadDir = mkdtempSync(join(tmpdir(), "little-imp-published-download-"));
    const archivePath = join(releaseDir, archiveName);
    const signatureCalls: string[][] = [];
    const signatureRunner: SignatureRunner = (command, args) => {
      signatureCalls.push([command, ...args]);
      const stdout = args.includes("--verify")
        ? `[GNUPG:] VALIDSIG ${"A".repeat(40)} 2026-11-18 1 0 4 0 22 10 00 ${PINNED}\n`
        : "";
      return { status: 0, stdout, stderr: "" };
    };

    mkdirSync(releaseDir, { recursive: true });
    writeFileSync(archivePath, "published archive bytes\n");
    writeFileSync(join(releaseDir, `${archiveName}.sha256`), `${sha256(archivePath)}  ${archiveName}\n`);
    writeFileSync(join(releaseDir, `${archiveName}.asc`), "signature\n");
    writeFileSync(join(releaseDir, "grimoire-release-key.asc"), "public key\n");

    const result = await downloadPublishedReleaseArtifact({
      version,
      platform,
      releaseBaseUrl: "https://downloads.example.test/releases/v1.3.1",
      downloadDir,
      fetchImpl: fetchFromReleaseDir(releaseDir),
      signatureRunner,
      signingKeyFingerprint: PINNED,
    });

    const downloadedArchivePath = join(downloadDir, archiveName);
    expect(result.archivePath).toBe(downloadedArchivePath);
    expect(result.checksumPath).toBe(`${downloadedArchivePath}.sha256`);
    expect(result.signaturePath).toBe(`${downloadedArchivePath}.asc`);
    expect(result.checksumVerified).toBe(true);
    expect(result.signatureVerified).toBe(true);
    expect(signatureCalls).toEqual([
      ["gpg", "--batch", "--quiet", "--import", join(downloadDir, "grimoire-release-key.asc")],
      ["gpg", "--batch", "--status-fd", "1", "--verify", `${downloadedArchivePath}.asc`, downloadedArchivePath],
    ]);
  });

  async function publishSigned(signerFingerprint: string, includeKey = true) {
    const version = "1.3.1";
    const archiveName = releaseArchiveName(version, "linux");
    const releaseDir = mkdtempSync(join(tmpdir(), "little-imp-published-release-"));
    const downloadDir = mkdtempSync(join(tmpdir(), "little-imp-published-download-"));
    writeFileSync(join(releaseDir, archiveName), "published archive bytes\n");
    writeFileSync(join(releaseDir, `${archiveName}.sha256`), `${sha256(join(releaseDir, archiveName))}  ${archiveName}\n`);
    writeFileSync(join(releaseDir, `${archiveName}.asc`), "signature\n");
    if (includeKey) writeFileSync(join(releaseDir, "grimoire-release-key.asc"), "public key\n");
    return downloadPublishedReleaseArtifact({
      version,
      platform: "linux",
      releaseBaseUrl: "https://downloads.example.test/releases/v1.3.1",
      downloadDir,
      fetchImpl: fetchFromReleaseDir(releaseDir),
      signingKeyFingerprint: PINNED,
      signatureRunner: (_command, args) => ({
        status: 0,
        stdout: args.includes("--verify") ? `[GNUPG:] VALIDSIG ${"B".repeat(40)} x x x x x x x x ${signerFingerprint}\n` : "",
      }),
    });
  }

  it("rejects a valid signature made by a key other than the pinned release key", async () => {
    await expect(publishSigned("C".repeat(40))).rejects.toThrow("not made by the pinned release key");
  });

  it("rejects a signed release that does not publish the release key", async () => {
    await expect(publishSigned(PINNED, false)).rejects.toThrow("grimoire-release-key.asc");
  });

  it("rejects published release artifacts when the checksum does not match", async () => {
    const version = "1.2.3-beta";
    const platform = "linux";
    const archiveName = releaseArchiveName(version, platform);
    const releaseDir = mkdtempSync(join(tmpdir(), "little-imp-published-release-"));
    const downloadDir = mkdtempSync(join(tmpdir(), "little-imp-published-download-"));

    writeFileSync(join(releaseDir, archiveName), "tampered archive bytes\n");
    writeFileSync(join(releaseDir, `${archiveName}.sha256`), `${"0".repeat(64)}  ${archiveName}\n`);

    await expect(
      downloadPublishedReleaseArtifact({
        version,
        platform,
        releaseBaseUrl: "https://downloads.example.test/releases/v1.2.3-beta",
        downloadDir,
        fetchImpl: fetchFromReleaseDir(releaseDir),
      })
    ).rejects.toThrow("Checksum mismatch");
  });

  it("fails published release validation when a required detached signature is missing", async () => {
    const version = "1.2.3-beta";
    const platform = "linux";
    const archiveName = releaseArchiveName(version, platform);
    const releaseDir = mkdtempSync(join(tmpdir(), "little-imp-published-release-"));
    const downloadDir = mkdtempSync(join(tmpdir(), "little-imp-published-download-"));
    const archivePath = join(releaseDir, archiveName);
    let signatureCalls = 0;

    writeFileSync(archivePath, "published archive bytes\n");
    writeFileSync(join(releaseDir, `${archiveName}.sha256`), `${sha256(archivePath)}  ${archiveName}\n`);

    await expect(
      downloadPublishedReleaseArtifact({
        version,
        platform,
        releaseBaseUrl: "https://downloads.example.test/releases/v1.2.3-beta",
        downloadDir,
        fetchImpl: fetchFromReleaseDir(releaseDir),
        requireSignature: true,
        signatureRunner: () => {
          signatureCalls += 1;
          return { status: 0, stdout: "", stderr: "" };
        },
      })
    ).rejects.toThrow("Missing detached signature");
    expect(signatureCalls).toBe(0);
  });

  it("derives restore-safe backup names from daemon backup paths", () => {
    expect(backupNameFromPath("/tmp/littleimp/backups/2026-05-27T08-00-00-000Z")).toBe(
      "2026-05-27T08-00-00-000Z"
    );
    expect(() => backupNameFromPath("/tmp/littleimp/backups/")).toThrow("Backup path did not include a name");
  });

  it("rejects unsafe release archive layouts before extraction", () => {
    expect(
      archiveRootDirectoryNameFromEntries([
        "little-imp-0.1.0-beta-linux/",
        "little-imp-0.1.0-beta-linux/daemon/install.sh",
      ], "linux")
    ).toBe("little-imp-0.1.0-beta-linux");

    expect(() =>
      archiveRootDirectoryNameFromEntries([
        "little-imp-0.1.0-beta-linux/daemon/install.sh",
        "../outside.txt",
      ], "linux")
    ).toThrow("Unsafe archive path");

    expect(() =>
      archiveRootDirectoryNameFromEntries([
        "little-imp-0.1.0-beta-linux/daemon/install.sh",
        "unexpected-root/file.txt",
      ], "linux")
    ).toThrow("exactly one top-level directory");
  });

  it("times out child commands instead of hanging indefinitely", async () => {
    const result = await runCommandCapture(
      process.execPath,
      ["-e", "setTimeout(() => {}, 5000)"],
      { cwd: process.cwd(), env: process.env, timeoutMs: 50 }
    );

    expect(result.timedOut).toBe(true);
    expect(result.status).toBeNull();
  });

  it("covers the MVP installed-app journeys without relying on a development server", () => {
    for (const expected of [
      "POST /bookmarks",
      "GET /search",
      "POST /import",
      "waitForBookmarkUrl",
      "importedBookmarkUrl",
      "GET /export",
      "GET /settings",
      "POST /backup",
      "POST /restore",
      "with its native installer",
      'outputDir: join(dirs.rootDir, "release")',
      "grimoire CLI and littleimp compatibility alias",
      "grimoire update check",
      "data survives upgrade",
      "uninstall without purge",
      "Native uninstall",
      "daemon.log",
    ]) {
      expect(smokeRunner).toContain(expected);
    }
  });
});
