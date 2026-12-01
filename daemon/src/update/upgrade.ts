import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { createHash } from "crypto";
import { tmpdir } from "os";
import { basename, join, resolve } from "path";
import { spawnSync } from "child_process";
import { releaseArchiveFileName } from "./release-names.js";

export type ReleasePlatform = "macos" | "linux";

export type InstallerRunner = (
  command: string,
  args: string[],
  options?: {
    encoding?: BufferEncoding;
    env?: NodeJS.ProcessEnv;
  }
) => {
  status: number | null;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
  error?: Error;
};

/**
 * Pinned primary-key fingerprint of the Grimoire release signing key. Used when
 * LITTLEIMP_UPGRADE_SIGNING_KEY_FINGERPRINTS is not set; matches install.sh.
 */
export const RELEASE_SIGNING_KEY_FINGERPRINT = "DB04AD8F2F2CB7753F0DFA3FED72EFB58D928945";
const RELEASE_KEY_NAME = "grimoire-release-key.asc";

export type DownloadedUpgradeArtifact = {
  archivePath: string;
  checksumPath: string;
  signaturePath?: string;
  /** Published release signing key, imported into an isolated keyring to verify the signature. */
  keyPath?: string;
};

export type VerifiedUpgradeArtifact = {
  archivePath: string;
  checksumVerified: true;
  signatureVerified: boolean;
  extractedRoot: string;
  version: string;
};

export class UpgradeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpgradeError";
  }
}

export function detectReleasePlatform(platform = process.platform): ReleasePlatform {
  if (platform === "darwin") return "macos";
  if (platform === "linux") return "linux";
  throw new UpgradeError(`Unsupported OS: ${platform}. Only macOS and Linux are supported.`);
}

export function releaseArchiveName(version: string, platform = detectReleasePlatform()): string {
  assertSafeReleaseVersion(version);
  return releaseArchiveFileName(version, platform);
}

export function defaultReleaseBaseUrl(version: string): string {
  assertSafeReleaseVersion(version);
  return `https://github.com/goniszewski/grimoire/releases/download/v${version}`;
}

export function rollbackGuidance(previousVersion: string, targetVersion: string): string[] {
  return [
    `Previous user data remains under ~/.local/share/littleimp after the ${targetVersion} upgrade attempt.`,
    `To roll back to ${previousVersion}, rerun the previous release's verified installer with --upgrade.`,
    "Check ~/.local/share/littleimp/logs/daemon.log and daemon.error.log before retrying.",
  ];
}

export function createUpgradeWorkDir(): string {
  return mkdtempSync(join(tmpdir(), "littleimp-upgrade-"));
}

export function removeUpgradeWorkDir(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

export async function downloadUpgradeArtifact(options: {
  version: string;
  releaseBaseUrl: string;
  workDir: string;
  fetchImpl?: typeof fetch;
  platform?: ReleasePlatform;
  /** When true (default), refuse upgrades without a detached signature. */
  requireSignature?: boolean;
}): Promise<DownloadedUpgradeArtifact> {
  const platform = options.platform ?? detectReleasePlatform();
  const archiveName = releaseArchiveName(options.version, platform);
  const baseUrl = assertHttpsReleaseBaseUrl(options.releaseBaseUrl);
  const archivePath = join(options.workDir, archiveName);
  const checksumPath = `${archivePath}.sha256`;
  const signaturePath = `${archivePath}.asc`;
  const fetchImpl = options.fetchImpl ?? fetch;
  const requireSignature = options.requireSignature !== false;

  await downloadRequired(fetchImpl, `${baseUrl}/${archiveName}`, archivePath, archiveName);
  await downloadRequired(fetchImpl, `${baseUrl}/${archiveName}.sha256`, checksumPath, `${archiveName}.sha256`);
  const hasSignature = await downloadOptional(fetchImpl, `${baseUrl}/${archiveName}.asc`, signaturePath);
  const keyPath = join(options.workDir, RELEASE_KEY_NAME);
  if (hasSignature) {
    await downloadRequired(fetchImpl, `${baseUrl}/${RELEASE_KEY_NAME}`, keyPath, RELEASE_KEY_NAME);
  }

  if (requireSignature && !hasSignature) {
    throw new UpgradeError(
      `Detached signature ${archiveName}.asc is required for remote upgrades. ` +
        `Refusing checksum-only install from ${baseUrl}.`
    );
  }

  return {
    archivePath,
    checksumPath,
    signaturePath: hasSignature ? signaturePath : undefined,
    keyPath: hasSignature ? keyPath : undefined,
  };
}

export function verifyAndExtractUpgradeArtifact(options: {
  archivePath: string;
  checksumPath: string;
  signaturePath?: string;
  /** Published release key; when set, the signature is verified in an isolated keyring. */
  keyPath?: string;
  signatureRunner?: InstallerRunner;
  env?: Record<string, string | undefined>;
  workDir: string;
  /**
   * When true (default unless allow-unsigned escape hatch), refuse upgrades
   * without a verified detached signature.
   */
  requireSignature?: boolean;
}): VerifiedUpgradeArtifact {
  const archivePath = resolve(options.archivePath);
  const checksumPath = resolve(options.checksumPath);
  const archiveName = basename(archivePath);
  const requireSignature =
    options.requireSignature ?? !allowUnsignedUpgrade(options.env);

  verifyChecksum(archivePath, checksumPath, archiveName);
  const signatureVerified = verifySignatureIfPresent(
    archivePath,
    options.signaturePath,
    options.signatureRunner,
    options.env,
    options.keyPath
  );

  if (requireSignature && !signatureVerified) {
    throw new UpgradeError(
      `Detached signature verification is required for ${archiveName}. ` +
        `Provide a valid .asc signature, or set LITTLEIMP_ALLOW_UNSIGNED_UPGRADE=1 / pass --allow-unsigned for an emergency checksum-only install.`
    );
  }

  const archiveRoot = validateArchiveMembers(archivePath, archiveName);
  validateArchiveEntryTypes(archivePath, archiveName);
  extractArchive(archivePath, options.workDir, archiveName);

  const extractedRoot = join(options.workDir, archiveRoot);
  const installerPath = join(extractedRoot, "daemon", "install.sh");
  const installerStats = existsSync(installerPath) ? lstatSync(installerPath) : null;
  if (!installerStats || installerStats.isSymbolicLink() || !installerStats.isFile() || (installerStats.mode & 0o111) === 0) {
    throw new UpgradeError("Verified archive does not contain a regular executable daemon/install.sh.");
  }

  return {
    archivePath,
    checksumVerified: true,
    signatureVerified,
    extractedRoot,
    version: readArtifactVersion(extractedRoot, archiveRoot),
  };
}

export function runNativeUpgradeInstaller(options: {
  extractedRoot: string;
  runner?: InstallerRunner;
  env?: Record<string, string | undefined>;
}): void {
  const runner = options.runner ?? defaultInstallerRunner;
  const installerPath = join(options.extractedRoot, "daemon", "install.sh");
  const result = runner("bash", [installerPath, "--upgrade"], {
    encoding: "utf8",
    env: sanitizedEnv(options.env),
  });

  if (result.error) {
    throw new UpgradeError(`Could not run native installer: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = outputToString(result.stderr).trim();
    const detail = stderr ? ` ${stderr}` : "";
    throw new UpgradeError(`Native installer failed with exit code ${result.status ?? "unknown"}.${detail}`);
  }
}

function assertSafeReleaseVersion(version: string): void {
  if (!/^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(version)) {
    throw new UpgradeError(`Release version contains unsupported characters: ${version}`);
  }
}

const MAX_UPGRADE_ARTIFACT_BYTES = 512 * 1024 * 1024; // 512 MiB

function allowUnsignedUpgrade(env?: Record<string, string | undefined>): boolean {
  const value = env?.LITTLEIMP_ALLOW_UNSIGNED_UPGRADE ?? process.env.LITTLEIMP_ALLOW_UNSIGNED_UPGRADE;
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function assertHttpsReleaseBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new UpgradeError(`Release base URL must be a valid https URL: ${raw}`);
  }
  if (url.protocol !== "https:") {
    throw new UpgradeError(`Release base URL must use https: ${raw}`);
  }
  if (url.username || url.password) {
    throw new UpgradeError("Release base URL must not include embedded credentials.");
  }
  return trimmed;
}

function configuredSigningFingerprints(env?: Record<string, string | undefined>): string[] {
  const raw =
    env?.LITTLEIMP_UPGRADE_SIGNING_KEY_FINGERPRINTS ??
    process.env.LITTLEIMP_UPGRADE_SIGNING_KEY_FINGERPRINTS ??
    "";
  return raw
    .split(",")
    .map((part) => part.replace(/\s+/g, "").toUpperCase())
    .filter(Boolean);
}

async function readBodyWithCap(res: Response, maxBytes: number, label: string): Promise<Uint8Array> {
  const contentLength = res.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > maxBytes) {
    await res.body?.cancel();
    throw new UpgradeError(`${label} Content-Length ${contentLength} exceeds ${maxBytes} byte limit.`);
  }

  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(0);

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new UpgradeError(`${label} exceeded ${maxBytes} byte download limit.`);
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function downloadRequired(
  fetchImpl: typeof fetch,
  url: string,
  outputPath: string,
  label: string
): Promise<void> {
  const res = await fetchArtifact(fetchImpl, url, label);
  if (!res.ok) {
    throw new UpgradeError(`Could not download ${label} from ${url} (HTTP ${res.status}).`);
  }
  const bytes = await readBodyWithCap(res, MAX_UPGRADE_ARTIFACT_BYTES, label);
  writeFileSync(outputPath, bytes);
}

async function downloadOptional(fetchImpl: typeof fetch, url: string, outputPath: string): Promise<boolean> {
  const res = await fetchArtifact(fetchImpl, url, "detached signature");
  if (res.status === 404) return false;
  if (!res.ok) {
    throw new UpgradeError(`Could not download detached signature from ${url} (HTTP ${res.status}).`);
  }
  const bytes = await readBodyWithCap(res, MAX_UPGRADE_ARTIFACT_BYTES, "Detached signature");
  writeFileSync(outputPath, bytes);
  return true;
}
async function fetchArtifact(fetchImpl: typeof fetch, url: string, label: string): Promise<Response> {
  try {
    return await fetchImpl(url);
  } catch (err) {
    throw new UpgradeError(`Could not download ${label} from ${url}: ${String(err)}`);
  }
}

function verifyChecksum(archivePath: string, checksumPath: string, archiveName: string): void {
  const expected = expectedChecksumFromFile(checksumPath, archiveName);
  const actual = sha256File(archivePath);
  if (actual !== expected) {
    throw new UpgradeError(`Checksum mismatch for ${archiveName}. Refusing to upgrade.`);
  }
}

function expectedChecksumFromFile(checksumPath: string, archiveName: string): string {
  const line = readFileSync(checksumPath, "utf8").split(/\r?\n/)[0] ?? "";
  const match = line.match(/^([A-Fa-f0-9]{64})\s+\*?(.+)$/);
  if (!match || match[2] !== archiveName) {
    throw new UpgradeError(`Checksum file is invalid for ${archiveName}.`);
  }
  return match[1].toLowerCase();
}

function sha256File(path: string): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(path));
  return hash.digest("hex");
}

function verifySignatureIfPresent(
  archivePath: string,
  signaturePath?: string,
  runner?: InstallerRunner,
  env?: Record<string, string | undefined>,
  keyPath?: string
): boolean {
  const resolvedSignaturePath = signaturePath ? resolve(signaturePath) : `${archivePath}.asc`;
  if (!existsSync(resolvedSignaturePath)) return false;
  const run = runner ?? defaultInstallerRunner;

  // With a published key, verify in a throwaway keyring so the result does not
  // depend on, or change, the user's own GnuPG state. Without one (offline
  // --archive installs) fall back to the user's keyring; the fingerprint pin
  // below still applies.
  const gnupgHome = keyPath ? mkdtempSync(join(tmpdir(), "grimoire-upgrade-gnupg-")) : undefined;
  const gpgEnv = sanitizedEnv(gnupgHome ? { ...env, GNUPGHOME: gnupgHome } : env);

  try {
    if (keyPath && gnupgHome) {
      chmodSync(gnupgHome, 0o700);
      const imported = run("gpg", ["--batch", "--quiet", "--import", resolve(keyPath)], {
        encoding: "utf8",
        env: gpgEnv,
      });
      if (imported.error) {
        throw new UpgradeError("A detached signature was provided, but gpg is not installed. Install gpg and retry.");
      }
      if (imported.status !== 0) {
        throw new UpgradeError("Could not import the release signing key. Refusing to upgrade.");
      }
    }

    const result = run("gpg", ["--batch", "--status-fd", "1", "--verify", resolvedSignaturePath, archivePath], {
      encoding: "utf8",
      env: gpgEnv,
    });

    if (result.error) {
      throw new UpgradeError("A detached signature was provided, but gpg is not installed. Install gpg and retry.");
    }
    if (result.status !== 0) {
      throw new UpgradeError(`Signature verification failed for ${basename(archivePath)}. Refusing to upgrade.`);
    }

    const configured = configuredSigningFingerprints(env);
    const allowedFingerprints = configured.length > 0 ? configured : [RELEASE_SIGNING_KEY_FINGERPRINT];
    // GPG's human-readable output includes signer UIDs and primary-key
    // summaries, so it must not be used for key pinning. `VALIDSIG` is the
    // machine-readable record: its first field is the signing (sub)key and its
    // last field is the signer's primary key; either may be pinned.
    const found = outputToString(result.stdout)
      .split(/\r?\n/)
      .flatMap((line) => {
        const fields = line.trim().split(/\s+/);
        if (fields[0] !== "[GNUPG:]" || fields[1] !== "VALIDSIG") return [];
        return [fields[2], fields.at(-1)];
      })
      .filter((fingerprint): fingerprint is string => /^([A-F0-9]{40}|[A-F0-9]{64})$/i.test(fingerprint ?? ""))
      .map((fingerprint) => fingerprint.toUpperCase());
    if (!found.some((fp) => allowedFingerprints.includes(fp))) {
      throw new UpgradeError(
        "Signature was not made by the pinned Grimoire release key (or a key in LITTLEIMP_UPGRADE_SIGNING_KEY_FINGERPRINTS). Refusing to upgrade."
      );
    }

    return true;
  } finally {
    if (gnupgHome) rmSync(gnupgHome, { recursive: true, force: true });
  }
}

function validateArchiveMembers(archivePath: string, archiveName: string): string {
  const members = runTar(["-tzf", archivePath], `Could not inspect archive contents for ${archiveName}.`)
    .split(/\r?\n/)
    .filter(Boolean);

  if (members.length === 0) {
    throw new UpgradeError(`Archive is empty: ${archiveName}.`);
  }

  let archiveRoot = "";
  for (const member of members) {
    if (!isSafeArchiveMember(member)) {
      throw new UpgradeError(`Unsafe archive path: ${member}`);
    }
    const memberRoot = member.split("/")[0];
    if (!archiveRoot) archiveRoot = memberRoot;
    if (archiveRoot !== memberRoot) {
      throw new UpgradeError(`Archive must contain a single release root directory: ${archiveName}.`);
    }
  }

  return archiveRoot;
}

function isSafeArchiveMember(member: string): boolean {
  return !(
    member === "" ||
    member.startsWith("/") ||
    member === ".." ||
    member.startsWith("../") ||
    member.includes("/../") ||
    member.endsWith("/..") ||
    member.includes("\\")
  );
}

function validateArchiveEntryTypes(archivePath: string, archiveName: string): void {
  const listing = runTar(["-tvzf", archivePath], `Could not inspect archive entry types for ${archiveName}.`);
  for (const line of listing.split(/\r?\n/)) {
    if (!line) continue;
    const entryType = line[0];
    if (entryType !== "-" && entryType !== "d") {
      throw new UpgradeError(`Archive contains unsupported entry type '${entryType}' in ${archiveName}.`);
    }
  }
}

function extractArchive(archivePath: string, workDir: string, archiveName: string): void {
  runTar(["-xzf", archivePath, "-C", workDir], `Could not extract archive ${archiveName}.`);
}

function runTar(args: string[], failureMessage: string): string {
  const result = spawnSync("tar", args, { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    throw new UpgradeError(failureMessage);
  }
  return outputToString(result.stdout);
}

function readArtifactVersion(extractedRoot: string, archiveRoot: string): string {
  const versionPath = join(extractedRoot, "VERSION");
  if (existsSync(versionPath)) {
    const version = readFileSync(versionPath, "utf8").trim();
    if (version) return version;
  }

  const match = archiveRoot.match(/^little-imp-(.+)-(macos|linux)$/);
  return match?.[1] ?? archiveRoot;
}

function defaultInstallerRunner(command: string, args: string[], options?: { encoding?: BufferEncoding; env?: NodeJS.ProcessEnv }) {
  return spawnSync(command, args, options);
}

function sanitizedEnv(env?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(env ?? {})) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

function outputToString(value: string | Buffer | undefined): string {
  if (typeof value === "string") return value;
  return value?.toString("utf8") ?? "";
}
