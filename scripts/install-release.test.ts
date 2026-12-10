import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const projectRoot = process.cwd();
const installerPath = join(projectRoot, "install.sh");

function writeExecutable(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  chmodSync(path, 0o755);
}

function sha256(path: string): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(path));
  return hash.digest("hex");
}

function platformName(): "macos" | "linux" {
  return process.platform === "darwin" ? "macos" : "linux";
}

function commandPath(command: string): string {
  const result = spawnSync("bash", ["-lc", `command -v ${command}`], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`Could not find ${command}: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function createFakeBin(
  options: { signatureHttpStatus?: number; releaseDirForHttp?: string } = {}
): string {
  const binDir = mkdtempSync(join(tmpdir(), "little-imp-install-bin-"));
  writeExecutable(
    join(binDir, "bun"),
    ["#!/usr/bin/env bash", "echo '1.1.0'", ""].join("\n")
  );

  if (options.signatureHttpStatus) {
    const realCurl = commandPath("curl");
    writeExecutable(
      join(binDir, "curl"),
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        "args=(\"$@\")",
        'url=""',
        'output=""',
        "wants_status=0",
        'for ((i = 0; i < ${#args[@]}; i++)); do',
        '  case "${args[$i]}" in',
        "    -o)",
        '      output="${args[$((i + 1))]:-}"',
        "      ;;",
        "    -w|--write-out)",
        "      wants_status=1",
        "      ;;",
        "    http://*|https://*|file://*)",
        '      url="${args[$i]}"',
        "      ;;",
        "  esac",
        "done",
        'case "${url}" in',
        "  https://updates.example.test/*)",
        '    file="${url##*/}"',
        '    if [[ "${file}" == *.asc ]]; then',
        "      if (( wants_status )); then",
        `        printf '${options.signatureHttpStatus}'`,
        "        exit 0",
        "      fi",
        "      echo 'signature endpoint failed' >&2",
        "      exit 22",
        "    fi",
        '    if [[ -z "${output}" ]]; then',
        "      echo 'missing -o output path' >&2",
        "      exit 2",
        "    fi",
        `    cp ${JSON.stringify(options.releaseDirForHttp ?? "")}/"\${file}" "\${output}"`,
        "    if (( wants_status )); then printf '200'; fi",
        "    exit 0",
        "    ;;",
        "esac",
        `exec ${JSON.stringify(realCurl)} "$@"`,
        "",
      ].join("\n")
    );
  }

  return binDir;
}

function createReleaseFixture(options: { version?: string } = {}) {
  const releaseDir = mkdtempSync(join(tmpdir(), "little-imp-install-release-"));
  const payloadStage = join(releaseDir, "payload");
  const version = options.version ?? "1.2.3-beta";
  const platform = platformName();
  const archiveRoot = `little-imp-${version}-${platform}`;
  const archiveName = `${version === "1.3.1" ? "grimoire" : "little-imp"}-${version}-${platform}.tar.gz`;
  const archivePath = join(releaseDir, archiveName);
  const markerPath = join(releaseDir, "installer-called.txt");
  const payloadRoot = join(payloadStage, archiveRoot);

  mkdirSync(join(payloadRoot, "daemon"), { recursive: true });
  writeExecutable(
    join(payloadRoot, "daemon", "install.sh"),
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'printf "%s\\n" "$*" > "${LITTLEIMP_TEST_INSTALL_MARKER:?}"',
      "",
    ].join("\n")
  );

  const tar = spawnSync("tar", ["-czf", archivePath, "-C", payloadStage, archiveRoot], {
    encoding: "utf8",
  });
  if (tar.status !== 0) {
    throw new Error(tar.stderr);
  }

  const digest = sha256(archivePath);
  writeFileSync(join(releaseDir, `${archiveName}.sha256`), `${digest}  ${archiveName}\n`);

  return {
    archiveName,
    markerPath,
    releaseDir,
    releaseUrl: pathToFileURL(releaseDir).href,
    version,
  };
}

function createUnsafeReleaseFixture() {
  const releaseDir = mkdtempSync(join(tmpdir(), "little-imp-install-release-"));
  const payloadStage = join(releaseDir, "payload");
  const version = "1.2.3-beta";
  const platform = platformName();
  const archiveRoot = `little-imp-${version}-${platform}`;
  const archiveName = `${archiveRoot}.tar.gz`;
  const archivePath = join(releaseDir, archiveName);
  const markerPath = join(releaseDir, "installer-called.txt");

  mkdirSync(payloadStage, { recursive: true });
  writeFileSync(join(releaseDir, "escape.txt"), "outside archive root\n");

  const tar = spawnSync("tar", ["-czf", archivePath, "-C", payloadStage, "../escape.txt"], {
    encoding: "utf8",
  });
  if (tar.status !== 0) {
    throw new Error(tar.stderr);
  }

  const digest = sha256(archivePath);
  writeFileSync(join(releaseDir, `${archiveName}.sha256`), `${digest}  ${archiveName}\n`);

  return {
    archiveName,
    markerPath,
    releaseDir,
    releaseUrl: pathToFileURL(releaseDir).href,
    version,
  };
}

function createSymlinkInstallerFixture() {
  const releaseDir = mkdtempSync(join(tmpdir(), "little-imp-install-release-"));
  const payloadStage = join(releaseDir, "payload");
  const version = "1.2.3-beta";
  const platform = platformName();
  const archiveRoot = `little-imp-${version}-${platform}`;
  const archiveName = `${archiveRoot}.tar.gz`;
  const archivePath = join(releaseDir, archiveName);
  const markerPath = join(releaseDir, "installer-called.txt");
  const payloadRoot = join(payloadStage, archiveRoot);
  const externalInstallerPath = join(releaseDir, "external-install.sh");

  writeExecutable(
    externalInstallerPath,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'printf "unexpected\\n" > "${LITTLEIMP_TEST_INSTALL_MARKER:?}"',
      "",
    ].join("\n")
  );
  mkdirSync(join(payloadRoot, "daemon"), { recursive: true });
  symlinkSync(externalInstallerPath, join(payloadRoot, "daemon", "install.sh"));

  const tar = spawnSync("tar", ["-czf", archivePath, "-C", payloadStage, archiveRoot], {
    encoding: "utf8",
  });
  if (tar.status !== 0) {
    throw new Error(tar.stderr);
  }

  const digest = sha256(archivePath);
  writeFileSync(join(releaseDir, `${archiveName}.sha256`), `${digest}  ${archiveName}\n`);

  return {
    archiveName,
    markerPath,
    releaseDir,
    releaseUrl: pathToFileURL(releaseDir).href,
    version,
  };
}

function runInstaller(fixture: ReturnType<typeof createReleaseFixture>, args: string[] = [], extraEnv = {}) {
  const result = spawnSync("bash", [installerPath, ...args], {
    cwd: projectRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${createFakeBin()}:${process.env.PATH ?? ""}`,
      LITTLEIMP_RELEASE_BASE_URL: fixture.releaseUrl,
      LITTLEIMP_TEST_INSTALL_MARKER: fixture.markerPath,
      LITTLEIMP_VERSION: fixture.version,
      // Most fixtures are unsigned; signature enforcement has its own tests below.
      LITTLEIMP_ALLOW_UNSIGNED_UPGRADE: "1",
      ...extraEnv,
    },
  });

  return result;
}

describe("one-command release installer", () => {
  it("downloads future releases with Grimoire archive filenames", () => {
    const fixture = createReleaseFixture({ version: "1.3.1" });
    const result = runInstaller(fixture, ["--upgrade"]);
    expect(result.status).toBe(0);
    expect(fixture.archiveName).toMatch(/^grimoire-1\.3\.1-/);
    expect(result.stdout).toContain(`Checksum verified: ${fixture.archiveName}`);
    expect(readFileSync(fixture.markerPath, "utf8").trim()).toBe("--upgrade");
  });

  it("runs the native installer for a plain install with no mode arguments", () => {
    const fixture = createReleaseFixture();

    const result = runInstaller(fixture);

    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain("unbound variable");
    expect(readFileSync(fixture.markerPath, "utf8").trim()).toBe("");
  });

  it("downloads the platform archive, verifies its checksum, and runs the native installer", () => {
    const fixture = createReleaseFixture();

    const result = runInstaller(fixture, ["--upgrade"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Checksum verified: ${fixture.archiveName}`);
    expect(result.stdout).toContain("No detached signature found; checksum verified only");
    expect(readFileSync(fixture.markerPath, "utf8").trim()).toBe("--upgrade");
  });

  it("refuses a release without a detached signature by default", () => {
    const fixture = createReleaseFixture();

    const result = runInstaller(fixture, ["--upgrade"], { LITTLEIMP_ALLOW_UNSIGNED_UPGRADE: "" });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("No detached signature");
    expect(result.stderr).toContain("LITTLEIMP_ALLOW_UNSIGNED_UPGRADE=1");
    expect(existsSync(fixture.markerPath)).toBe(false);
  });

  it("does not run the native installer when archive checksum verification fails", () => {
    const fixture = createReleaseFixture();
    writeFileSync(
      join(fixture.releaseDir, `${fixture.archiveName}.sha256`),
      `${"0".repeat(64)}  ${fixture.archiveName}\n`
    );

    const result = runInstaller(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Checksum mismatch for ${fixture.archiveName}`);
    expect(existsSync(fixture.markerPath)).toBe(false);
  });

  it("does not extract archives containing paths outside the release root", () => {
    const fixture = createUnsafeReleaseFixture();

    const result = runInstaller(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unsafe archive path:");
    expect(result.stderr).toContain("escape.txt");
    expect(existsSync(fixture.markerPath)).toBe(false);
  });

  it("rejects unsafe release version values before downloading artifacts", () => {
    const fixture = createReleaseFixture();

    const result = runInstaller(fixture, [], {
      LITTLEIMP_VERSION: "../1.2.3",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Release version contains unsupported characters: ../1.2.3");
    expect(result.stdout).not.toContain("Downloading");
    expect(existsSync(fixture.markerPath)).toBe(false);
  });

  it("does not run a native installer path that is a symlink", () => {
    const fixture = createSymlinkInstallerFixture();

    const result = runInstaller(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Archive contains unsupported entry type 'l'");
    expect(existsSync(fixture.markerPath)).toBe(false);
  });

  it("does not silently ignore HTTP errors when checking for a detached signature", () => {
    const fixture = createReleaseFixture();
    const fakeBin = createFakeBin({ releaseDirForHttp: fixture.releaseDir, signatureHttpStatus: 500 });

    const result = runInstaller(fixture, [], {
      LITTLEIMP_RELEASE_BASE_URL: `https://updates.example.test/${fixture.version}`,
      PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Could not download detached signature");
    expect(result.stdout).not.toContain("No detached signature found");
    expect(existsSync(fixture.markerPath)).toBe(false);
  });

  describe("detached signature verification", () => {
    const gpgAvailable = spawnSync("gpg", ["--version"]).status === 0;
    const run = gpgAvailable ? it : it.skip;

    /** Signs the fixture archive with a throwaway key and publishes the public key beside it. */
    function signFixture(fixture: ReturnType<typeof createReleaseFixture>) {
      const home = mkdtempSync(join(tmpdir(), "little-imp-gpg-"));
      chmodSync(home, 0o700);
      const env = { ...process.env, GNUPGHOME: home };
      const gpg = (args: string[]) => spawnSync("gpg", ["--batch", "--yes", ...args], { env, encoding: "utf8" });
      const generated = gpg(["--passphrase", "", "--quick-generate-key", "Test Signer <test@example.invalid>", "ed25519", "sign", "1d"]);
      if (generated.status !== 0) throw new Error(generated.stderr);
      const listing = gpg(["--with-colons", "--fingerprint", "--list-secret-keys"]).stdout;
      const fingerprint = /^fpr:+([A-F0-9]{40}):/m.exec(listing)?.[1] ?? "";
      const archive = join(fixture.releaseDir, fixture.archiveName);
      const signed = gpg(["--detach-sign", "--output", `${archive}.asc`, archive]);
      if (signed.status !== 0) throw new Error(signed.stderr);
      const exported = gpg(["--armor", "--export", fingerprint]);
      writeFileSync(join(fixture.releaseDir, "grimoire-release-key.asc"), exported.stdout);
      return fingerprint;
    }

    run("verifies against the published key in an isolated keyring and pins its fingerprint", () => {
      const fixture = createReleaseFixture();
      const fingerprint = signFixture(fixture);

      const result = runInstaller(fixture, [], { LITTLEIMP_RELEASE_SIGNING_KEY_FINGERPRINT: fingerprint });

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`Signature verified: ${fixture.archiveName}.asc (key ${fingerprint})`);
      expect(existsSync(fixture.markerPath)).toBe(true);
    });

    run("refuses a valid signature made by a key other than the pinned one", () => {
      const fixture = createReleaseFixture();
      signFixture(fixture);

      const result = runInstaller(fixture, [], {
        LITTLEIMP_RELEASE_SIGNING_KEY_FINGERPRINT: "DB04AD8F2F2CB7753F0DFA3FED72EFB58D928945",
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("not made by the pinned Grimoire release key");
      expect(existsSync(fixture.markerPath)).toBe(false);
    });

    run("refuses a tampered archive", () => {
      const fixture = createReleaseFixture();
      const fingerprint = signFixture(fixture);
      const archive = join(fixture.releaseDir, fixture.archiveName);
      writeFileSync(archive, Buffer.concat([readFileSync(archive), Buffer.from("tamper")]));
      writeFileSync(`${archive}.sha256`, `${sha256(archive)}  ${fixture.archiveName}\n`);

      const result = runInstaller(fixture, [], { LITTLEIMP_RELEASE_SIGNING_KEY_FINGERPRINT: fingerprint });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Signature verification failed");
      expect(existsSync(fixture.markerPath)).toBe(false);
    });

    run("refuses when a signature is published without the release key", () => {
      const fixture = createReleaseFixture();
      const fingerprint = signFixture(fixture);
      rmSync(join(fixture.releaseDir, "grimoire-release-key.asc"));

      const result = runInstaller(fixture, [], { LITTLEIMP_RELEASE_SIGNING_KEY_FINGERPRINT: fingerprint });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Could not download grimoire-release-key.asc");
      expect(existsSync(fixture.markerPath)).toBe(false);
    });
  });
});
