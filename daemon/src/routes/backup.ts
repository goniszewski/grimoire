import { Hono } from "hono";
import { Database } from "bun:sqlite";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  copyFileSync,
  renameSync,
  readFileSync,
  rmSync,
  realpathSync,
  existsSync,
  writeFileSync,
  accessSync,
  constants as fsConstants,
} from "fs";
import { join, resolve, basename, dirname, isAbsolute } from "path";
import { tmpdir } from "os";
import { version as APP_VERSION } from "../../package.json";
import { Config } from "../config.js";
import { log } from "../logger.js";
import { sanitizeUpstreamError } from "../lib/upstream-error.js";
import { settingsManager, type Settings } from "../settings.js";
import { backupCronError, effectiveBackupCron, nextCronRunAt } from "../lib/cron.js";
import {
  BackupPackageError,
  createEncryptedBackupPackage,
  extractEncryptedBackupPackage,
  type EncryptedBackupPackageResult,
} from "../backup/package.js";
import { BackupVerificationError } from "../backup/verification.js";
import {
  s3ConfigPresent,
  uploadToS3,
  downloadFromS3,
  listS3Objects,
  testS3Connection,
} from "../lib/s3.js";
import { runMigrations } from "../db/migrations.js";
import {
  localHealthUrl,
  restartCommandForPlatform,
  rollbackInstructions,
} from "../restore-recovery.js";
import {
  applyRestoredMedia,
  checksumsWithoutMedia,
  copyBackupMedia,
  exceedsPortableMediaCap,
  isBackupMediaPath,
  manifestWithoutMedia,
  MEDIA_OMITTED_WARNING,
  PORTABLE_BACKUP_MEDIA_CAP_BYTES,
} from "../backup/media.js";
import { isBackupLockHeld, releaseBackupLock, tryAcquireBackupLock } from "../backup/lock.js";
import { carryForwardIntegrationTokens } from "../db/integration-token-repository.js";
import { planRestoredSettings } from "../backup/restore-settings.js";
import { deviceFolderSuffix, loadDeviceIdentity, setDeviceName } from "../backup/device.js";

interface BackupDeps {
  db: Database;
  /** Absolute path to the live SQLite file. */
  dbPath: string;
  /** Data directory root. Defaults to Config.DATA_DIR. */
  dataDir?: string;
  /**
   * Override S3 config — used in tests to inject mocked settings without
   * touching the settingsManager singleton.
   */
  s3Config?: import("../settings.js").BackupS3Settings;
  /**
   * Called right before a restore closes `db`, so background work using the
   * handle (scheduled tasks) can stop instead of failing on a closed database.
   */
  onDatabaseClose?: () => void;
}

const BACKUP_FORMAT_VERSION = 1;
const MIN_RESTORE_APP_VERSION = "0.1.0-beta";
const CHECKSUM_ALGORITHM = "sha256";
const SETTINGS_SECRETS_POLICY = "secrets omitted; current local secrets are preserved on restore";
const SNAPSHOT_FILE = "snapshot.db";
const MANIFEST_FILE = "manifest.json";
const CHECKSUM_FILE = "checksums.sha256";
const SETTINGS_FILE = "data/settings.json";
const LOCAL_BACKUP_NAME_RE = /^[A-Za-z0-9._-]+$/;

type PortableSettings = {
  ai: {
    provider: Settings["ai"]["provider"];
    fallbacks: Settings["ai"]["fallbacks"];
    openai: { model: string };
    ollama: Settings["ai"]["ollama"];
    anthropic: Omit<Settings["ai"]["anthropic"], "api_key">;
    openrouter: Omit<Settings["ai"]["openrouter"], "api_key">;
    openai_compatible: Omit<Settings["ai"]["openai_compatible"], "api_key">;
    deepseek: Omit<Settings["ai"]["deepseek"], "api_key">;
    cheaperinference: Omit<Settings["ai"]["cheaperinference"], "api_key">;
    requesty: Omit<Settings["ai"]["requesty"], "api_key">;
    trustedrouter: Omit<Settings["ai"]["trustedrouter"], "api_key">;
    litellm: Omit<Settings["ai"]["litellm"], "api_key">;
    embeddings: {
      provider: Settings["ai"]["embeddings"]["provider"];
      model: string;
      ollama: Settings["ai"]["embeddings"]["ollama"];
      openai_compatible: Omit<Settings["ai"]["embeddings"]["openai_compatible"], "api_key">;
    };
  };
  app: {
    autostart: boolean;
    theme: Settings["app"]["theme"];
    lock: { enabled: boolean };
  };
  backup: {
    local: Settings["backup"]["local"];
    schedule: Settings["backup"]["schedule"];
    s3: Pick<Settings["backup"]["s3"], "endpoint" | "bucket" | "region" | "prefix">;
  };
};

interface BackupManifest {
  version: number;
  backup_format_version: number;
  app_version: string;
  created_at: string;
  db_size_bytes: number;
  bookmark_count: number;
  database: {
    filename: typeof SNAPSHOT_FILE;
    schema_version: string;
    size_bytes: number;
  };
  settings: {
    included: boolean;
    filename: typeof SETTINGS_FILE;
    secrets_policy: typeof SETTINGS_SECRETS_POLICY;
  };
  checksum_algorithm: typeof CHECKSUM_ALGORITHM;
  included_files: string[];
  compatibility: {
    min_app_version: string;
    restore_supported: boolean;
  };
  /** "scheduled" for snapshots made by the schedule; only those are pruned by retention. */
  trigger?: BackupTrigger;
  /** Device that made the snapshot; retention and the due-check only act on their own device's snapshots. */
  device_id?: string;
  /** The device's label from device.json (never the host name). */
  device_name?: string;
}

export type BackupTrigger = "manual" | "scheduled";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function backupsDir(dataDir: string): string {
  return join(dataDir, "backups");
}

/** Compute SHA-256 hex digest of a file. */
async function sha256File(path: string): Promise<string> {
  const data = await Bun.file(path).arrayBuffer();
  const hashBuf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** ISO-8601 timestamp safe for use in filenames (colons and dots replaced). */
function safeTimestamp(): string {
  return new Date().toISOString().replace(/:/g, "-").replace(/\./g, "-");
}

function countBookmarks(db: Database): number {
  const row = db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM bookmarks").get();
  return row?.n ?? 0;
}

/**
 * Assert that a constructed file path contains no single-quote characters.
 * This guards the VACUUM INTO SQL string interpolation against injection if the
 * path derivation ever changes (e.g. DATA_DIR set by an operator to a path
 * containing unusual characters). Throws if violated.
 */
function assertSafeSqlPath(path: string): void {
  if (path.includes("'")) {
    throw new Error(`Unsafe path for SQL: contains single-quote character: ${path}`);
  }
}

function statusError(message: string, status = 422): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function currentSchemaVersion(db: Database): string {
  try {
    const row = db
      .query<{ version: string }, []>("SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1")
      .get();
    return row?.version ?? "0000";
  } catch {
    return "0000";
  }
}

function portableEndpoint(provider: { base_url: string; model: string }) {
  return { base_url: provider.base_url, model: provider.model };
}

function portableSettings(settings: Settings): PortableSettings {
  return {
    ai: {
      provider: settings.ai.provider,
      fallbacks: [...settings.ai.fallbacks],
      openai: {
        model: settings.ai.openai.model,
      },
      ollama: {
        base_url: settings.ai.ollama.base_url,
        model: settings.ai.ollama.model,
      },
      anthropic: {
        base_url: settings.ai.anthropic.base_url,
        model: settings.ai.anthropic.model,
      },
      openrouter: {
        base_url: settings.ai.openrouter.base_url,
        model: settings.ai.openrouter.model,
      },
      openai_compatible: {
        base_url: settings.ai.openai_compatible.base_url,
        model: settings.ai.openai_compatible.model,
      },
      deepseek: portableEndpoint(settings.ai.deepseek),
      cheaperinference: portableEndpoint(settings.ai.cheaperinference),
      requesty: portableEndpoint(settings.ai.requesty),
      trustedrouter: portableEndpoint(settings.ai.trustedrouter),
      litellm: portableEndpoint(settings.ai.litellm),
      embeddings: {
        provider: settings.ai.embeddings.provider,
        model: settings.ai.embeddings.model,
        ollama: { base_url: settings.ai.embeddings.ollama.base_url },
        openai_compatible: {
          base_url: settings.ai.embeddings.openai_compatible.base_url,
          model: settings.ai.embeddings.openai_compatible.model,
        },
      },
    },
    app: {
      autostart: settings.app.autostart,
      theme: settings.app.theme,
      lock: {
        enabled: settings.app.lock.enabled,
      },
    },
    backup: {
      local: {
        destination_path: settings.backup.local.destination_path,
      },
      schedule: {
        enabled: settings.backup.schedule.enabled,
        cron: settings.backup.schedule.cron,
        retention_count: settings.backup.schedule.retention_count,
      },
      s3: {
        endpoint: settings.backup.s3.endpoint,
        bucket: settings.backup.s3.bucket,
        region: settings.backup.s3.region,
        prefix: settings.backup.s3.prefix,
      },
    },
  };
}

function assertSafeBackupRelativePath(relativePath: string): void {
  if (
    !relativePath ||
    relativePath.includes("\\") ||
    relativePath.includes("..") ||
    isAbsolute(relativePath)
  ) {
    throw statusError(`Invalid checksum path: ${relativePath}`);
  }
}

function parseChecksumFile(contents: string): Array<{ hash: string; relativePath: string }> {
  const entries = contents
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^([a-fA-F0-9]{64})\s{2}(.+)$/);
      if (!match) {
        throw statusError("Checksum file is malformed");
      }
      const [, hash, relativePath] = match;
      assertSafeBackupRelativePath(relativePath);
      return { hash: hash.toLowerCase(), relativePath };
    });

  if (entries.length === 0) {
    throw statusError("Checksum file is empty");
  }

  return entries;
}

async function writeChecksums(
  rootDir: string,
  relativePaths: string[],
  checksumPath: string,
  knownHashes: Map<string, string> = new Map()
): Promise<void> {
  const lines: string[] = [];
  for (const relativePath of relativePaths) {
    assertSafeBackupRelativePath(relativePath);
    const hash = knownHashes.get(relativePath) ?? (await sha256File(join(rootDir, relativePath)));
    lines.push(`${hash}  ${relativePath}`);
  }
  await Bun.write(checksumPath, `${lines.join("\n")}\n`);
}

async function verifyChecksums(rootDir: string, checksumPath: string): Promise<string[]> {
  if (!existsSync(checksumPath)) {
    throw statusError("Backup checksum file is required");
  }

  const entries = parseChecksumFile(await Bun.file(checksumPath).text());
  const verified: string[] = [];
  for (const entry of entries) {
    const filePath = join(rootDir, entry.relativePath);
    if (!existsSync(filePath)) {
      throw statusError(`Checksum entry is missing file: ${entry.relativePath}`);
    }
    const actualHash = await sha256File(filePath);
    if (actualHash !== entry.hash) {
      throw statusError(`Checksum mismatch for ${entry.relativePath} — backup file may be corrupted`);
    }
    verified.push(entry.relativePath);
  }

  if (!verified.includes(SNAPSHOT_FILE)) {
    throw statusError("Checksum file must include snapshot.db");
  }

  return verified;
}

function readManifest(manifestPath: string, maxSchemaVersion: string): BackupManifest {
  if (!existsSync(manifestPath)) {
    throw statusError("Backup manifest is required");
  }

  let parsed: Partial<BackupManifest> & { version?: number };
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as Partial<BackupManifest> & { version?: number };
  } catch {
    throw statusError("Backup manifest is malformed");
  }

  const formatVersion = parsed.backup_format_version ?? parsed.version;
  if (typeof formatVersion !== "number" || !Number.isSafeInteger(formatVersion) || formatVersion < 1) {
    throw statusError("Backup manifest is missing backup_format_version");
  }
  if (formatVersion > BACKUP_FORMAT_VERSION) {
    throw statusError(`Unsupported backup format version: ${formatVersion}`);
  }

  if (parsed.checksum_algorithm && parsed.checksum_algorithm !== CHECKSUM_ALGORITHM) {
    throw statusError(`Unsupported checksum algorithm: ${parsed.checksum_algorithm}`);
  }

  if (parsed.compatibility?.restore_supported === false) {
    throw statusError("Backup manifest marks restore as unsupported");
  }

  if (parsed.database?.filename && parsed.database.filename !== SNAPSHOT_FILE) {
    throw statusError(`Unsupported database filename in manifest: ${parsed.database.filename}`);
  }

  if (parsed.settings?.included && parsed.settings.filename !== SETTINGS_FILE) {
    throw statusError(`Unsupported settings filename in manifest: ${parsed.settings.filename}`);
  }

  if (parsed.included_files && !Array.isArray(parsed.included_files)) {
    throw statusError("Backup manifest included_files must be an array");
  }

  if (parsed.included_files) {
    for (const relativePath of parsed.included_files) {
      if (typeof relativePath !== "string") {
        throw statusError("Backup manifest included_files must contain only strings");
      }
      assertSafeBackupRelativePath(relativePath);
    }
  }

  const schemaVersion = parsed.database?.schema_version;
  if (schemaVersion !== undefined && typeof schemaVersion !== "string") {
    throw statusError("Backup database schema_version must be a string");
  }
  if (schemaVersion && schemaVersion > maxSchemaVersion) {
    throw statusError(`Backup schema version ${schemaVersion} is newer than this daemon supports`);
  }

  return {
    version: parsed.version ?? formatVersion,
    backup_format_version: formatVersion,
    app_version: parsed.app_version ?? "unknown",
    created_at: parsed.created_at ?? new Date(0).toISOString(),
    db_size_bytes: parsed.db_size_bytes ?? parsed.database?.size_bytes ?? 0,
    bookmark_count: parsed.bookmark_count ?? 0,
    database: parsed.database ?? {
      filename: SNAPSHOT_FILE,
      schema_version: "0000",
      size_bytes: parsed.db_size_bytes ?? 0,
    },
    settings: parsed.settings ?? {
      included: false,
      filename: SETTINGS_FILE,
      secrets_policy: SETTINGS_SECRETS_POLICY,
    },
    checksum_algorithm: parsed.checksum_algorithm ?? CHECKSUM_ALGORITHM,
    included_files: parsed.included_files ?? [SNAPSHOT_FILE],
    compatibility: parsed.compatibility ?? {
      min_app_version: MIN_RESTORE_APP_VERSION,
      restore_supported: true,
    },
  };
}

// ─── Shared backup creation ───────────────────────────────────────────────────

export interface BackupResult {
  path: string;
  size_bytes: number;
  bookmark_count: number;
  created_at: string;
  remote_url?: string;
  /** Set when S3 is configured but uploading this backup failed. */
  remote_error?: string;
  /** Cached media files that could not be copied and are not in this backup. */
  media_skipped?: number;
  /** True when media was left out of the S3 upload to stay within the size cap. */
  media_omitted?: boolean;
  warnings?: string[];
}

/**
 * Returns the effective backup directory: the custom destination_path from
 * settings (when set and absolute), or <dataDir>/backups.
 * Shared by the HTTP routes and the scheduled backup task.
 */
export function resolveBackupsDir(dataDir: string = Config.DATA_DIR): string {
  const customPath = settingsManager.read().backup.local?.destination_path ?? "";
  if (customPath && isAbsolute(customPath)) {
    return resolve(customPath);
  }
  return resolve(backupsDir(dataDir));
}

/**
 * Newest earlier snapshot and its recorded checksums, for hard-linking
 * unchanged media. Prefers this device's newest snapshot; another device's is
 * used only when this device has none (linking still checks file contents).
 */
function previousSnapshotChecksums(
  resolvedBackupsDir: string,
  device: { id: string; name: string; renamed_at: string | null }
): { dir: string; checksums: Map<string, string> } | null {
  const entries = listBackups(resolvedBackupsDir, device.id, device);
  const newest = entries.find((entry) => entry.is_this_device) ?? entries[0];
  if (!newest) return null;
  try {
    const entries = parseChecksumFile(readFileSync(join(newest.path, CHECKSUM_FILE), "utf8"));
    return {
      dir: newest.path,
      checksums: new Map(entries.map((entry) => [entry.relativePath, entry.hash])),
    };
  } catch {
    return null;
  }
}

/**
 * Creates a new backup snapshot in <resolvedBackupsDir>/<timestamp>/.
 * Cached media files referenced by bookmark_media are copied alongside the
 * database so a restore brings images back (migrated uploads cannot be
 * re-fetched).
 */
export async function createBackupSnapshot(
  db: Database,
  resolvedBackupsDir: string,
  options: { dataDir?: string; trigger?: BackupTrigger } = {}
): Promise<BackupResult> {
  const dataDir = options.dataDir ?? Config.DATA_DIR;
  mkdirSync(resolvedBackupsDir, { recursive: true });
  const device = loadDeviceIdentity(dataDir);
  // Unchanged media is hard-linked from this device's newest earlier snapshot.
  const previous = previousSnapshotChecksums(resolvedBackupsDir, device);

  // The device suffix keeps folders unique when devices share a synced destination.
  const backupDir = join(resolvedBackupsDir, `${safeTimestamp()}-${deviceFolderSuffix(device.id)}`);
  mkdirSync(backupDir, { recursive: true });

  const snapshotPath = join(backupDir, SNAPSHOT_FILE);
  const manifestPath = join(backupDir, MANIFEST_FILE);
  const checksumPath = join(backupDir, CHECKSUM_FILE);
  const settingsPath = join(backupDir, SETTINGS_FILE);

  try {
    assertSafeSqlPath(snapshotPath);
    db.exec(`VACUUM INTO '${snapshotPath}'`);

    mkdirSync(join(backupDir, "data"), { recursive: true });
    await Bun.write(settingsPath, JSON.stringify(portableSettings(settingsManager.read()), null, 2));

    const media = await copyBackupMedia(snapshotPath, dataDir, backupDir, previous);
    const mediaFiles = media.files;

    const snapshotStat = statSync(snapshotPath);
    const bookmarkCount = countBookmarks(db);
    const createdAt = new Date().toISOString();
    const includedFiles = [SNAPSHOT_FILE, SETTINGS_FILE, ...mediaFiles];

    const manifest: BackupManifest = {
      version: 1,
      backup_format_version: BACKUP_FORMAT_VERSION,
      app_version: APP_VERSION,
      created_at: createdAt,
      db_size_bytes: snapshotStat.size,
      bookmark_count: bookmarkCount,
      database: {
        filename: SNAPSHOT_FILE,
        schema_version: currentSchemaVersion(db),
        size_bytes: snapshotStat.size,
      },
      settings: {
        included: true,
        filename: SETTINGS_FILE,
        secrets_policy: SETTINGS_SECRETS_POLICY,
      },
      checksum_algorithm: CHECKSUM_ALGORITHM,
      included_files: includedFiles,
      compatibility: {
        min_app_version: MIN_RESTORE_APP_VERSION,
        restore_supported: true,
      },
      trigger: options.trigger ?? "manual",
      device_id: device.id,
      device_name: device.name,
    };

    await Bun.write(manifestPath, JSON.stringify(manifest, null, 2));
    await writeChecksums(backupDir, includedFiles, checksumPath, media.hashes);

    log.info("Backup created", {
      path: backupDir,
      bookmarkCount,
      mediaFiles: mediaFiles.length,
      mediaLinked: media.linked,
      mediaSkipped: media.skipped,
    });

    return {
      path: backupDir,
      size_bytes: snapshotStat.size,
      bookmark_count: bookmarkCount,
      created_at: createdAt,
      ...(media.skipped > 0
        ? {
            media_skipped: media.skipped,
            warnings: [
              `${media.skipped} cached media file(s) could not be copied and are not in this backup; the database backup is complete.`,
            ],
          }
        : {}),
    };
  } catch (err) {
    // Clean up partial backup directory so the list doesn't show corrupt entries.
    try { rmSync(backupDir, { recursive: true, force: true }); } catch { /* best-effort */ }
    throw err;
  }
}

/**
 * Uploads a local backup directory to S3. Media and metadata are uploaded
 * first and snapshot.db last: remote listing only exposes snapshot.db entries
 * with manifest/checksum companions, so partial uploads are never shown as
 * restorable backups. Media is uploaded only while the whole backup stays
 * within PORTABLE_BACKUP_MEDIA_CAP_BYTES; above it the uploaded checksum file
 * and manifest leave media out and `media_omitted` is true.
 */
export async function uploadBackupToS3(
  s3cfg: import("../settings.js").BackupS3Settings,
  backupPath: string,
  options: { mediaCapBytes?: number } = {}
): Promise<{ url: string; media_omitted: boolean }> {
  const backupName = basename(backupPath);
  const checksumPath = join(backupPath, CHECKSUM_FILE);
  const checksumText = existsSync(checksumPath) ? readFileSync(checksumPath, "utf8") : null;
  const checksumFiles = checksumText ? parseChecksumFile(checksumText).map((entry) => entry.relativePath) : [];
  const mediaFiles = checksumFiles.filter(isBackupMediaPath);
  const mediaOmitted =
    mediaFiles.length > 0 &&
    exceedsPortableMediaCap(backupPath, checksumFiles, options.mediaCapBytes ?? PORTABLE_BACKUP_MEDIA_CAP_BYTES);

  const upload = async (relativePath: string, data: Uint8Array, contentType?: string): Promise<string> =>
    uploadToS3(s3cfg, `${s3cfg.prefix}${backupName}/${relativePath}`, data, contentType);
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

  if (!mediaOmitted) {
    for (const relativePath of mediaFiles) {
      const filePath = join(backupPath, relativePath);
      if (!existsSync(filePath)) continue;
      await upload(relativePath, await Bun.file(filePath).bytes(), "application/octet-stream");
    }
  }

  const manifestPath = join(backupPath, MANIFEST_FILE);
  if (existsSync(manifestPath)) {
    const manifestText = readFileSync(manifestPath, "utf8");
    await upload(MANIFEST_FILE, encode(mediaOmitted ? manifestWithoutMedia(manifestText) : manifestText), "application/json");
  }
  const settingsPath = join(backupPath, SETTINGS_FILE);
  if (existsSync(settingsPath)) {
    await upload(SETTINGS_FILE, await Bun.file(settingsPath).bytes(), "application/json");
  }
  if (checksumText !== null) {
    await upload(CHECKSUM_FILE, encode(mediaOmitted ? checksumsWithoutMedia(checksumText) : checksumText), "text/plain");
  }

  const url = await upload(SNAPSHOT_FILE, await Bun.file(join(backupPath, SNAPSHOT_FILE)).bytes());
  return { url, media_omitted: mediaOmitted };
}

/**
 * Creates a local backup and, when S3 is configured and not skipped, uploads
 * it. Used by POST /backup and by the scheduled backup task. An upload
 * failure keeps the local backup and is reported via `remote_error`.
 */
export async function createBackupWithRemote(
  db: Database,
  resolvedBackupsDir: string,
  options: {
    dataDir?: string;
    s3Config?: import("../settings.js").BackupS3Settings;
    skipRemote?: boolean;
    trigger?: BackupTrigger;
  } = {}
): Promise<BackupResult> {
  const result = await createBackupSnapshot(db, resolvedBackupsDir, {
    dataDir: options.dataDir,
    trigger: options.trigger,
  });
  const s3cfg = options.s3Config ?? settingsManager.read().backup.s3;
  if (options.skipRemote || !s3ConfigPresent(s3cfg)) return result;

  try {
    const uploaded = await uploadBackupToS3(s3cfg, result.path);
    if (!uploaded.media_omitted) return { ...result, remote_url: uploaded.url };
    log.warn("S3 upload: cached media left out (backup exceeds the size cap)", { path: result.path });
    return {
      ...result,
      remote_url: uploaded.url,
      media_omitted: true,
      warnings: [...(result.warnings ?? []), MEDIA_OMITTED_WARNING],
    };
  } catch (uploadErr) {
    log.warn("S3 upload failed (local backup kept)", { error: String(uploadErr) });
    return { ...result, remote_error: `Remote upload failed: ${String(uploadErr)}` };
  }
}

/**
 * Which snapshots count as this device's for retention and the due-check.
 * `claimUntagged`: snapshots without a device_id (made before devices were
 * recorded) also count. Only safe for the default <dataDir>/backups, which no
 * other device writes to unless the whole data directory is shared.
 */
export interface DeviceSnapshotScope {
  deviceId: string;
  claimUntagged?: boolean;
}

function ownedBy(entry: BackupEntry, scope: DeviceSnapshotScope): boolean {
  return entry.is_this_device || (scope.claimUntagged === true && entry.device_id === null);
}

/** True when `resolvedBackupsDir` is the default <dataDir>/backups. */
export function isDefaultBackupsDir(resolvedBackupsDir: string, dataDir: string): boolean {
  return resolve(resolvedBackupsDir) === resolve(backupsDir(dataDir));
}

/**
 * Creation time of the newest valid backup made by this device, or null if
 * none. Other devices' snapshots in a shared destination are ignored.
 */
export function latestBackupCreatedAt(resolvedBackupsDir: string, scope: DeviceSnapshotScope): Date | null {
  if (!existsSync(resolvedBackupsDir)) return null;
  const newest = listBackups(resolvedBackupsDir, scope.deviceId).find((entry) => ownedBy(entry, scope));
  if (!newest) return null;
  const time = Date.parse(newest.created_at);
  return Number.isFinite(time) ? new Date(time) : null;
}

// ─── Retention ────────────────────────────────────────────────────────────────

interface BackupEntry {
  name: string;
  path: string;
  size_bytes: number;
  bookmark_count: number;
  created_at: string;
  source: "local" | "remote";
  device_id: string | null;
  device_name: string | null;
  is_this_device: boolean;
}

interface BackupVerificationResult {
  ok: true;
  name: string;
  path: string;
  checksum_verified: true;
  verified_files: string[];
  bookmark_count: number;
  created_at: string;
}

interface EncryptedBackupPackageVerificationResult {
  ok: true;
  path: string;
  package_encrypted: true;
  checksum_verified: true;
  verified_files: string[];
  bookmark_count: number;
  created_at: string;
}

interface RestoreResult {
  restored_at: string;
  bookmark_count: number;
  checksum_verified: boolean;
  rollback_path: string;
  restart_required: true;
  restart_command: string;
  health_url: string;
  rollback_instructions: string[];
  /** Parts of the backup that were not restored (e.g. invalid settings). */
  warnings?: string[];
}

type BackupCreateRequest = {
  skip_remote?: boolean;
};

type BackupPackageRequest = {
  name: string;
  password: string;
};

type EncryptedBackupPackageRequest = {
  path: string;
  password: string;
};

const warnedNameMismatches = new Set<string>();

/**
 * Warns (once per snapshot per process) when a snapshot carries this device's
 * ID under another name after the last rename: another machine may be using a
 * copy of this data directory with the same ID.
 */
function warnOnDeviceNameMismatch(
  name: string,
  createdAt: string,
  snapshotDeviceName: string | null,
  device: { name: string; renamed_at: string | null }
): void {
  if (snapshotDeviceName === null || snapshotDeviceName === device.name) return;
  if (device.renamed_at && Date.parse(createdAt) < Date.parse(device.renamed_at)) return;
  if (warnedNameMismatches.has(name)) return;
  warnedNameMismatches.add(name);
  log.warn("Backup: a snapshot with this device's ID has a different device name; another machine may share this device ID", {
    snapshot: name,
    snapshot_device_name: snapshotDeviceName,
    device_name: device.name,
  });
}

/**
 * Lists all valid backups in a directory, sorted newest first. `is_this_device`
 * is true for snapshots whose manifest device_id matches `thisDeviceId`.
 * `thisDevice` (name and last rename) enables the shared-ID warning.
 */
function listBackups(
  resolvedBackupsDir: string,
  thisDeviceId?: string,
  thisDevice?: { name: string; renamed_at: string | null }
): BackupEntry[] {
  let entries: string[];
  try {
    mkdirSync(resolvedBackupsDir, { recursive: true });
    entries = readdirSync(resolvedBackupsDir);
  } catch {
    return [];
  }

  const mapped: Array<BackupEntry | null> = entries.map((name) => {
    const fullPath = join(resolvedBackupsDir, name);
    try {
      const st = statSync(fullPath);
      if (!st.isDirectory()) return null;
      const manifestPath = join(fullPath, "manifest.json");
      if (!existsSync(join(fullPath, SNAPSHOT_FILE)) || !existsSync(join(fullPath, CHECKSUM_FILE))) {
        return null;
      }
      let manifest: {
        created_at?: string;
        db_size_bytes?: number;
        bookmark_count?: number;
        device_id?: unknown;
        device_name?: unknown;
      } = {};
      try {
        manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as typeof manifest;
      } catch {
        return null;
      }
      const deviceId = typeof manifest.device_id === "string" && manifest.device_id ? manifest.device_id : null;
      const deviceName = typeof manifest.device_name === "string" ? manifest.device_name : null;
      const createdAt = manifest.created_at ?? new Date(st.mtimeMs).toISOString();
      const isThisDevice = deviceId !== null && deviceId === thisDeviceId;
      if (isThisDevice && thisDevice) warnOnDeviceNameMismatch(name, createdAt, deviceName, thisDevice);
      return {
        name,
        path: fullPath,
        size_bytes: manifest.db_size_bytes ?? st.size,
        bookmark_count: manifest.bookmark_count ?? 0,
        created_at: createdAt,
        source: "local" as BackupEntry["source"],
        device_id: deviceId,
        device_name: deviceName,
        is_this_device: isThisDevice,
      };
    } catch {
      return null;
    }
  });

  return mapped
    .filter((e): e is BackupEntry => e !== null)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

function isScheduledSnapshot(backupPath: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(join(backupPath, MANIFEST_FILE), "utf8")) as { trigger?: unknown };
    return manifest.trigger === "scheduled";
  } catch {
    return false;
  }
}

/**
 * Deletes this device's oldest scheduled snapshots beyond retentionCount.
 * Manual snapshots, snapshots from other devices sharing the destination,
 * snapshots without a device_id (unless `scope.claimUntagged`), encrypted
 * packages and anything else in the folder are never deleted. Returns the
 * number of backups deleted.
 */
export function applyRetentionPolicy(
  resolvedBackupsDir: string,
  retentionCount: number,
  scope: DeviceSnapshotScope
): number {
  const scheduled = listBackups(resolvedBackupsDir, scope.deviceId).filter(
    (entry) => ownedBy(entry, scope) && isScheduledSnapshot(entry.path)
  );
  const toDelete = scheduled.slice(retentionCount); // oldest are at the end (sorted newest-first)
  let deleted = 0;
  for (const entry of toDelete) {
    try {
      rmSync(entry.path, { recursive: true, force: true });
      log.info("Backup retention: deleted old snapshot", { name: entry.name });
      deleted++;
    } catch (err) {
      log.warn("Backup retention: failed to delete snapshot", { name: entry.name, error: String(err) });
    }
  }
  return deleted;
}

// ─── Route factory ────────────────────────────────────────────────────────────

/**
 * Schedule as reported by the API. An unusable saved cron is reported in
 * `error`, and next_run_at shows the daily 03:00 run the scheduler uses instead.
 */
function scheduleView(schedule: Settings["backup"]["schedule"]): {
  enabled: boolean;
  cron: string;
  retention_count: number;
  next_run_at: string | null;
  error?: string;
} {
  const { enabled, cron, retention_count } = schedule;
  const effective = effectiveBackupCron(cron);
  const next_run_at = enabled ? nextCronRunAt(effective.cron)?.toISOString() ?? null : null;
  return { enabled, cron, retention_count, next_run_at, ...(effective.error ? { error: effective.error } : {}) };
}

/**
 * Check whether an existing directory is writable WITHOUT creating it.
 * Use this for read-only status probes (e.g. GET /backup/destination).
 */
function checkWritable(dir: string): boolean {
  try {
    accessSync(dir, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensure a directory exists and is writable.
 * Creates the directory if absent (idempotent via mkdirSync recursive).
 * Use this before writing — not for read-only status checks.
 */
function ensureWritable(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function createBackupRoute(deps: BackupDeps): Hono {
  const router = new Hono();
  const resolvedDataDir = deps.dataDir ?? Config.DATA_DIR;
  const defaultBackupsDir = resolve(backupsDir(resolvedDataDir));

  /** Returns the effective S3 config: injected dep (tests) or live settings. */
  function getS3Config() {
    return deps.s3Config ?? settingsManager.read().backup.s3;
  }

  /**
   * Returns the effective backup directory:
   * custom destination_path from settings (when set and absolute), or the default.
   */
  function getBackupsDir(): string {
    if (deps.dataDir !== undefined) {
      // In tests we always use the injected dataDir — skip settings lookup.
      return defaultBackupsDir;
    }
    return resolveBackupsDir(resolvedDataDir);
  }

  function parseLocalBackupName(body: Record<string, unknown>): string {
    if (!body.name || typeof body.name !== "string") {
      throw statusError("Field 'name' (string) is required");
    }

    const name = body.name;
    if (
      name !== name.trim() ||
      name === "." ||
      !LOCAL_BACKUP_NAME_RE.test(name) ||
      name.includes("/") ||
      name.includes("\\") ||
      name.includes("..") ||
      basename(name) !== name
    ) {
      throw statusError("Invalid backup name");
    }

    return name;
  }

  function resolveLocalBackupPath(name: string): string {
    const resolvedBackupsDir = getBackupsDir();
    const backupPath = resolve(join(resolvedBackupsDir, name));

    if (!backupPath.startsWith(resolvedBackupsDir + "/") && backupPath !== resolvedBackupsDir) {
      log.warn("Backup path rejected: path traversal attempt", { name });
      throw statusError("Invalid backup name");
    }

    return backupPath;
  }

  function encryptedPackagePath(name: string): string {
    return resolve(join(getBackupsDir(), `${name}.littleimp-backup.enc`));
  }

  function resolveEncryptedPackagePath(path: string): string {
    const rawPath = path.trim();
    if (rawPath !== path || !rawPath) {
      throw statusError("Field 'path' must be a non-empty absolute path");
    }
    if (!isAbsolute(rawPath)) {
      throw statusError("Encrypted package path must be absolute");
    }

    const packagePath = resolve(rawPath);
    if (!packagePath.endsWith(".littleimp-backup.enc")) {
      throw statusError("Encrypted package path must end with .littleimp-backup.enc");
    }

    // Reject path-traversal attempts using component-level check
    const components = rawPath.split("/");
    for (const component of components) {
      if (component === "..") {
        throw statusError("Encrypted package path must not contain path traversal");
      }
    }

    let realPackagePath: string;
    try {
      const st = statSync(packagePath);
      if (!st.isFile()) {
        throw statusError("Encrypted package not found");
      }
      realPackagePath = realpathSync(packagePath);
    } catch (err) {
      if ((err as { status?: number }).status === 422) throw err;
      throw statusError("Encrypted package not found");
    }

    if (!realPackagePath.endsWith(".littleimp-backup.enc")) {
      throw statusError("Encrypted package path must resolve to a .littleimp-backup.enc file");
    }

    return packagePath;
  }

  function parseBackupPackageRequest(body: Record<string, unknown>): BackupPackageRequest {
    const name = parseLocalBackupName(body);
    if (typeof body.password !== "string") {
      throw statusError("Field 'password' (string) is required");
    }
    return { name, password: body.password };
  }

  function parseEncryptedPackageRequest(body: Record<string, unknown>): EncryptedBackupPackageRequest {
    if (typeof body.path !== "string") {
      throw statusError("Field 'path' (string) is required");
    }
    if (typeof body.password !== "string") {
      throw statusError("Field 'password' (string) is required");
    }

    return {
      path: resolveEncryptedPackagePath(body.path),
      password: body.password,
    };
  }

  async function verifyLocalBackupDirectory(backupPath: string, name: string): Promise<BackupVerificationResult> {
    try {
      const st = statSync(backupPath);
      if (!st.isDirectory()) {
        throw statusError("Backup not found");
      }
    } catch (err) {
      if ((err as { status?: number }).status === 422) throw err;
      throw statusError("Backup not found");
    }

    const snapshotPath = join(backupPath, SNAPSHOT_FILE);
    const checksumPath = join(backupPath, CHECKSUM_FILE);
    const manifestPath = join(backupPath, MANIFEST_FILE);
    const settingsPath = join(backupPath, SETTINGS_FILE);

    if (!existsSync(snapshotPath)) {
      throw statusError("Backup directory is missing snapshot.db");
    }

    const manifest = readManifest(manifestPath, currentSchemaVersion(deps.db));
    const verifiedFiles = await verifyChecksums(backupPath, checksumPath);

    if (manifest.settings.included && !verifiedFiles.includes(manifest.settings.filename)) {
      throw statusError("Checksum file must include backed-up settings");
    }

    if (manifest.settings.included && !existsSync(settingsPath)) {
      throw statusError("Backup settings file is missing");
    }

    return {
      ok: true,
      name,
      path: backupPath,
      checksum_verified: true,
      verified_files: verifiedFiles,
      bookmark_count: manifest.bookmark_count,
      created_at: manifest.created_at,
    };
  }

  /**
   * POST /backup
   * Creates a new backup snapshot in the configured backup directory.
   * If S3 config is present, also uploads the snapshot to S3.
   * Returns metadata about the created backup (remote_url when uploaded,
   * remote_error when S3 is configured but the upload failed).
   */
  router.post("/backup", async (c) => {
    if (!tryAcquireBackupLock()) {
      return c.json({ error: "A backup or restore operation is already in progress" }, 409);
    }

    try {
      let body: BackupCreateRequest = {};
      const contentType = c.req.header("content-type") ?? "";
      if (contentType.includes("application/json")) {
        let parsed: unknown;
        try {
          parsed = await c.req.json();
        } catch {
          return c.json({ error: "Request body must be valid JSON" }, 400);
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return c.json({ error: "Request body must be an object" }, 400);
        }
        body = parsed as BackupCreateRequest;
        if ("skip_remote" in body && typeof body.skip_remote !== "boolean") {
          return c.json({ error: "`skip_remote` must be a boolean" }, 422);
        }
      }

      const result = await createBackupWithRemote(deps.db, getBackupsDir(), {
        dataDir: resolvedDataDir,
        s3Config: getS3Config(),
        skipRemote: body.skip_remote === true,
      });
      return c.json(result, 201);
    } catch (err) {
      log.error("Backup failed", { error: String(err) });
      return c.json({ error: "Failed to create backup" }, 500);
    } finally {
      releaseBackupLock();
    }
  });

  /**
   * GET /backup/list[?include_remote=true]
   * Lists local backups (newest first).
   * When ?include_remote=true, also lists objects from S3 and merges them.
   */
  router.get("/backup/list", async (c) => {
    const device = loadDeviceIdentity(resolvedDataDir);
    const local = listBackups(getBackupsDir(), device.id, device);

    const includeRemote = c.req.query("include_remote") === "true";
    if (!includeRemote) {
      return c.json({ data: local });
    }

    const s3cfg = getS3Config();
    if (!s3ConfigPresent(s3cfg)) {
      return c.json({ error: "S3 is not configured" }, 422);
    }

    let remoteEntries: BackupEntry[] = [];
    try {
      const objects = await listS3Objects(s3cfg);
      const objectKeys = new Set(objects.map((obj) => obj.key));
      remoteEntries = objects
        .filter((obj) => {
          if (!obj.key.endsWith(`/${SNAPSHOT_FILE}`)) return false;
          const manifestKey = obj.key.replace(/\/snapshot\.db$/, `/${MANIFEST_FILE}`);
          const checksumKey = obj.key.replace(/\/snapshot\.db$/, `/${CHECKSUM_FILE}`);
          return objectKeys.has(manifestKey) && objectKeys.has(checksumKey);
        })
        .map((obj) => ({
          name: obj.key,
          path: `s3://${s3cfg.bucket}/${obj.key}`,
          size_bytes: obj.size_bytes,
          bookmark_count: 0,
          created_at: obj.last_modified,
          source: "remote" as const,
          // Reading each remote manifest would cost one download per entry.
          device_id: null,
          device_name: null,
          is_this_device: false,
        }));
    } catch (err) {
      log.warn("Failed to list S3 objects", { error: String(err) });
      return c.json({ error: "Failed to list remote backups" }, 500);
    }

    // Merge: local first, then remote, sorted newest first
    const all = [...local, ...remoteEntries].sort(
      (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
    );
    return c.json({ data: all });
  });

  /**
   * GET /backup/schedule
   * Returns the current schedule configuration and next run time.
   */
  /**
   * GET /backup/device
   * This device's ID and label, as recorded in the snapshots it makes.
   */
  router.get("/backup/device", (c) => {
    const device = loadDeviceIdentity(resolvedDataDir);
    return c.json({ data: { id: device.id, name: device.name } });
  });

  /**
   * PUT /backup/device
   * Renames this device. Body: { name: string } (trimmed, 1-64 characters,
   * no control characters).
   */
  router.put("/backup/device", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Request body must be valid JSON" }, 400);
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return c.json({ error: "Request body must be an object" }, 400);
    }
    try {
      const device = setDeviceName(resolvedDataDir, (body as Record<string, unknown>).name);
      return c.json({ data: { id: device.id, name: device.name } });
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 422 || status === 503) return c.json({ error: (err as Error).message }, status);
      log.error("Failed to save device name", { error: String(err) });
      return c.json({ error: "Device name could not be saved" }, 500);
    }
  });

  router.get("/backup/schedule", (c) => {
    return c.json({ data: scheduleView(settingsManager.read().backup.schedule) });
  });

  /**
   * PUT /backup/schedule
   * Updates the backup schedule configuration.
   * Body: { enabled?: boolean; cron?: string; retention_count?: number }
   */
  router.put("/backup/schedule", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Request body must be valid JSON" }, 400);
    }

    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return c.json({ error: "Request body must be an object" }, 400);
    }

    const patch = body as Record<string, unknown>;

    if ("enabled" in patch && typeof patch.enabled !== "boolean") {
      return c.json({ error: "`enabled` must be a boolean" }, 422);
    }

    if ("cron" in patch) {
      if (typeof patch.cron !== "string" || !(patch.cron as string).trim()) {
        return c.json({ error: "`cron` must be a non-empty string" }, 422);
      }
      const cronError = backupCronError(patch.cron);
      if (cronError) {
        return c.json({ error: `\`cron\` is invalid: ${cronError}` }, 422);
      }
    }

    if ("retention_count" in patch) {
      const rc = patch.retention_count;
      if (typeof rc !== "number" || !Number.isInteger(rc) || rc < 1) {
        return c.json({ error: "`retention_count` must be a positive integer" }, 422);
      }
    }

    try {
      const updated = settingsManager.write({
        backup: {
          schedule: {
            enabled: ("enabled" in patch ? patch.enabled : undefined) as boolean | undefined,
            cron: ("cron" in patch ? patch.cron : undefined) as string | undefined,
            retention_count: ("retention_count" in patch ? patch.retention_count : undefined) as number | undefined,
          } as { enabled: boolean; cron: string; retention_count: number },
        } as import("../settings.js").Settings["backup"],
      });
      return c.json({ data: scheduleView(updated.backup.schedule) });
    } catch (err) {
      log.error("Failed to persist schedule settings", { error: String(err) });
      return c.json({ error: "Failed to save schedule settings" }, 500);
    }
  });

  /**
   * GET /backup/destination
   * Returns the current backup folder path, whether it's custom, and whether it's writable.
   */
  router.get("/backup/destination", (c) => {
    const currentPath = getBackupsDir();
    const customPath = deps.dataDir !== undefined
      ? ""
      : (settingsManager.read().backup.local?.destination_path ?? "");
    const isCustom = !!(customPath && isAbsolute(customPath));
    // Use checkWritable (not ensureWritable) — a GET must not create directories.
    const writable = checkWritable(currentPath);
    return c.json({ data: { path: currentPath, is_custom: isCustom, writable } });
  });

  /**
   * PUT /backup/destination
   * Sets (or clears) the custom backup folder path.
   * Body: { path: string }  — empty string resets to default (DATA_DIR/backups/).
   * Validates that the path is absolute (or empty) and probes write access.
   */
  router.put("/backup/destination", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Request body must be valid JSON" }, 400);
    }

    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return c.json({ error: "Request body must be an object" }, 400);
    }

    const patch = body as Record<string, unknown>;

    if (!("path" in patch) || typeof patch.path !== "string") {
      return c.json({ error: "`path` (string) is required" }, 422);
    }

    const rawPath = (patch.path as string).trim();

    if (rawPath !== "" && !isAbsolute(rawPath)) {
      return c.json({ error: "`path` must be an absolute path (starting with /) or an empty string to reset to default" }, 422);
    }

    if (rawPath.includes("..")) {
      return c.json({ error: "`path` must not contain path traversal sequences (..)" }, 422);
    }

    if (rawPath.includes("'")) {
      return c.json({ error: "`path` must not contain single-quote characters" }, 422);
    }

    // Probe write access before persisting (unless clearing — the default path is always writable).
    // ensureWritable creates the dir if absent, which is intentional: we want to confirm the
    // path is usable before committing it to settings.
    if (rawPath) {
      const writable = ensureWritable(rawPath);
      if (!writable) {
        return c.json({ error: `Cannot write to the specified path: ${rawPath}` }, 422);
      }
    }

    try {
      settingsManager.write({
        backup: { local: { destination_path: rawPath } } as import("../settings.js").Settings["backup"],
      });
    } catch (err) {
      log.error("Failed to persist backup destination", { error: String(err) });
      return c.json({ error: "Failed to save backup destination" }, 500);
    }

    // Re-read effective path after persisting.
    // checkWritable (no mkdirSync) is safe here: ensureWritable above already created the dir.
    const effectivePath = rawPath && isAbsolute(rawPath) ? resolve(rawPath) : defaultBackupsDir;
    const isCustom = !!(rawPath && isAbsolute(rawPath));
    const writable = rawPath ? checkWritable(effectivePath) : checkWritable(defaultBackupsDir);
    return c.json({ data: { path: effectivePath, is_custom: isCustom, writable } });
  });

  /**
   * POST /backup/verify
   * Validates a local backup snapshot without replacing the live database.
   */
  router.post("/backup/verify", async (c) => {
    if (isBackupLockHeld()) {
      return c.json({ error: "A backup or restore operation is already in progress" }, 409);
    }

    let body: Record<string, unknown>;
    try {
      body = await c.req.json() as Record<string, unknown>;
    } catch {
      return c.json({ error: "Request body must be valid JSON" }, 400);
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return c.json({ error: "Request body must be an object" }, 400);
    }

    if (!tryAcquireBackupLock()) {
      return c.json({ error: "A backup or restore operation is already in progress" }, 409);
    }
    try {
      const name = parseLocalBackupName(body);
      const backupPath = resolveLocalBackupPath(name);
      const result = await verifyLocalBackupDirectory(backupPath, name);
      return c.json(result);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 422) return c.json({ error: (err as Error).message }, 422);
      log.error("Backup verification failed", { error: String(err) });
      return c.json({ error: "Backup verification failed" }, 500);
    } finally {
      releaseBackupLock();
    }
  });

  /**
   * POST /backup/package
   * Creates an encrypted package file from an existing local backup snapshot.
   */
  router.post("/backup/package", async (c) => {
    if (isBackupLockHeld()) {
      return c.json({ error: "A backup or restore operation is already in progress" }, 409);
    }

    let body: Record<string, unknown>;
    try {
      body = await c.req.json() as Record<string, unknown>;
    } catch {
      return c.json({ error: "Request body must be valid JSON" }, 400);
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return c.json({ error: "Request body must be an object" }, 400);
    }

    if (!tryAcquireBackupLock()) {
      return c.json({ error: "A backup or restore operation is already in progress" }, 409);
    }
    try {
      const { name, password } = parseBackupPackageRequest(body);
      const backupPath = resolveLocalBackupPath(name);
      const result: EncryptedBackupPackageResult = await createEncryptedBackupPackage({
        sourceDir: backupPath,
        outputPath: encryptedPackagePath(name),
        password,
      });
      return c.json(result, 201);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 422 || err instanceof BackupPackageError || err instanceof BackupVerificationError) {
        return c.json({ error: (err as Error).message }, 422);
      }
      log.error("Encrypted backup package creation failed", { error: String(err) });
      return c.json({ error: "Encrypted backup package creation failed" }, 500);
    } finally {
      releaseBackupLock();
    }
  });

  /**
   * POST /backup/package/verify
   * Decrypts and verifies an encrypted backup package without restoring it.
   */
  router.post("/backup/package/verify", async (c) => {
    if (isBackupLockHeld()) {
      return c.json({ error: "A backup or restore operation is already in progress" }, 409);
    }

    let body: Record<string, unknown>;
    try {
      body = await c.req.json() as Record<string, unknown>;
    } catch {
      return c.json({ error: "Request body must be valid JSON" }, 400);
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return c.json({ error: "Request body must be an object" }, 400);
    }

    if (!tryAcquireBackupLock()) {
      return c.json({ error: "A backup or restore operation is already in progress" }, 409);
    }
    const tmpVerifyDir = mkdtempSync(join(tmpdir(), "littleimp-verify-encrypted-"));
    try {
      const { path: packagePath, password } = parseEncryptedPackageRequest(body);
      const verification = await extractEncryptedBackupPackage({
        packagePath,
        outputDir: tmpVerifyDir,
        password,
      });
      const result: EncryptedBackupPackageVerificationResult = {
        ok: true,
        path: packagePath,
        package_encrypted: true,
        checksum_verified: verification.checksum_verified,
        verified_files: verification.verified_files,
        bookmark_count: verification.bookmark_count,
        created_at: verification.created_at,
      };
      return c.json(result);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 422 || err instanceof BackupPackageError || err instanceof BackupVerificationError) {
        return c.json({ error: (err as Error).message }, 422);
      }
      log.error("Encrypted backup package verification failed", { error: String(err) });
      return c.json({ error: "Encrypted backup package verification failed" }, 500);
    } finally {
      try { rmSync(tmpVerifyDir, { recursive: true, force: true }); } catch { /* best-effort */ }
      releaseBackupLock();
    }
  });

  /**
   * Shared restore logic: validates a backup directory and replaces the live database file.
   */
  async function restoreFromBackupDirectory(
    backupRoot: string,
    options: { allowUnsafeNoChecksum?: boolean } = {}
  ): Promise<{ bookmark_count: number; checksum_verified: boolean; rollback_path: string; warnings: string[] }> {
    const snapshotPath = join(backupRoot, SNAPSHOT_FILE);
    const checksumPath = join(backupRoot, CHECKSUM_FILE);
    const manifestPath = join(backupRoot, MANIFEST_FILE);
    const settingsPath = join(backupRoot, SETTINGS_FILE);

    if (!existsSync(snapshotPath)) {
      throw statusError("Backup directory is missing snapshot.db");
    }

    const manifest = readManifest(manifestPath, currentSchemaVersion(deps.db));

    let checksumVerified = false;
    if (options.allowUnsafeNoChecksum) {
      if (existsSync(checksumPath)) {
        await verifyChecksums(backupRoot, checksumPath);
        checksumVerified = true;
      }
    } else {
      const verifiedFiles = await verifyChecksums(backupRoot, checksumPath);
      if (manifest.settings.included && !verifiedFiles.includes(manifest.settings.filename)) {
        throw statusError("Checksum file must include backed-up settings");
      }
      checksumVerified = true;
    }

    // Settings never block a restore: unusable parts are dropped with a warning
    // and the library is restored anyway.
    const warnings: string[] = [];
    let settingsPatch: Record<string, unknown> | null = null;
    if (manifest.settings.included) {
      if (!existsSync(settingsPath)) {
        throw statusError("Backup settings file is missing");
      }
      let parsedSettings: unknown = undefined;
      try {
        parsedSettings = JSON.parse(readFileSync(settingsPath, "utf8"));
      } catch {
        warnings.push("The backup's settings file is malformed; settings were not restored.");
      }
      if (parsedSettings !== undefined) {
        // Keep this machine's backup destination, schedule and S3 connection.
        const plan = planRestoredSettings(
          parsedSettings,
          settingsManager.read(),
          settingsManager.snapshotOverrides()
        );
        for (const note of plan.notes) log.info(`Restore: ${note}`);
        if (plan.error) {
          warnings.push(`The backup's settings were not restored: ${plan.error}`);
        } else {
          warnings.push(...plan.warnings);
          settingsPatch = plan.patch;
        }
      }
      for (const warning of warnings) log.warn(`Restore: ${warning}`);
    }

    const rollbackPath = join(resolvedDataDir, "restore-rollbacks", `pre-restore-${safeTimestamp()}`);

    // --- Checkpoint WAL and create rollback data before replacement ---
    try {
      deps.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch (err) {
      log.warn("Restore: WAL checkpoint failed before rollback copy", { error: String(err) });
    }

    mkdirSync(rollbackPath, { recursive: true });
    if (existsSync(deps.dbPath)) {
      copyFileSync(deps.dbPath, join(rollbackPath, basename(deps.dbPath)));
    }
    const walPath = `${deps.dbPath}-wal`;
    const shmPath = `${deps.dbPath}-shm`;
    if (existsSync(walPath)) copyFileSync(walPath, join(rollbackPath, basename(walPath)));
    if (existsSync(shmPath)) copyFileSync(shmPath, join(rollbackPath, basename(shmPath)));

    const restoreDbDir = mkdtempSync(join(tmpdir(), "littleimp-restore-db-"));
    const restoreDbPath = join(restoreDbDir, SNAPSHOT_FILE);
    const replacementPath = join(dirname(deps.dbPath), `${basename(deps.dbPath)}.restore-${safeTimestamp()}.tmp`);
    let previousSettings: Record<string, unknown> | null = null;
    let settingsApplied = false;
    let restoredBookmarkIds = new Set<string>();
    try {
      copyFileSync(snapshotPath, restoreDbPath);
      const restoreDb = new Database(restoreDbPath);
      try {
        runMigrations(restoreDb);
        // Live token revocations/rotations win over the snapshot.
        carryForwardIntegrationTokens(deps.db, restoreDb);
        restoredBookmarkIds = new Set(
          restoreDb.query<{ id: string }, []>("SELECT id FROM bookmarks").all().map((row) => row.id)
        );
      } finally {
        restoreDb.close();
      }

      copyFileSync(restoreDbPath, replacementPath);

      if (settingsPatch) {
        previousSettings = settingsManager.snapshotOverrides();
        settingsManager.write(settingsPatch as unknown as Partial<Settings>);
        settingsApplied = true;
      }

      // From this point the daemon process is in restore maintenance mode.
      // The existing handle is intentionally closed; callers must restart.
      deps.onDatabaseClose?.();
      deps.db.close();

      if (existsSync(walPath)) rmSync(walPath);
      if (existsSync(shmPath)) rmSync(shmPath);
      renameSync(replacementPath, deps.dbPath);
    } catch (err) {
      if (settingsApplied && previousSettings) {
        try {
          settingsManager.restoreOverrides(previousSettings);
        } catch (rollbackErr) {
          log.error("Restore: failed to roll back settings after database replacement failure", {
            error: String(rollbackErr),
          });
        }
      }
      throw err;
    } finally {
      try { rmSync(replacementPath, { force: true }); } catch { /* best-effort */ }
      try { rmSync(restoreDbDir, { recursive: true, force: true }); } catch { /* best-effort */ }
    }

    log.info("Restore: database file replaced", { from: snapshotPath, to: deps.dbPath, rollbackPath });

    const mediaResult = applyRestoredMedia({
      dataDir: resolvedDataDir,
      rollbackPath,
      restoredBookmarkIds,
      backupRoot,
      backupMediaFiles: existsSync(checksumPath)
        ? parseChecksumFile(readFileSync(checksumPath, "utf8"))
            .map((entry) => entry.relativePath)
            .filter(isBackupMediaPath)
        : [],
    });
    log.info("Restore: media cache updated", mediaResult);

    return {
      bookmark_count: manifest.bookmark_count,
      checksum_verified: checksumVerified,
      rollback_path: rollbackPath,
      warnings,
    };
  }

  function restoreResult(restored: {
    bookmark_count: number;
    checksum_verified: boolean;
    rollback_path: string;
    warnings: string[];
  }): RestoreResult {
    const { bookmark_count: bookmarkCount, checksum_verified: checksumVerified, rollback_path: rollbackPath } = restored;
    const restartCommand = restartCommandForPlatform();
    return {
      ...(restored.warnings.length > 0 ? { warnings: restored.warnings } : {}),
      restored_at: new Date().toISOString(),
      bookmark_count: bookmarkCount,
      checksum_verified: checksumVerified,
      rollback_path: rollbackPath,
      restart_required: true,
      restart_command: restartCommand,
      health_url: localHealthUrl(Config.HOST, Config.PORT),
      rollback_instructions: rollbackInstructions(rollbackPath, deps.dbPath, restartCommand, {
        mediaCacheDir: join(resolvedDataDir, "media-cache"),
      }),
    };
  }

  /**
   * POST /restore
   * Restores the database from a local backup directory or a remote S3 object.
   *
   * Local form:   { name: string }  — basename of a directory inside DATA_DIR/backups/.
   * Remote form:  { source: "remote", key: string }  — S3 object key to download.
   *
   * The daemon must be restarted after a successful restore.
   */
  router.post("/restore", async (c) => {
    if (!tryAcquireBackupLock()) {
      return c.json({ error: "A backup or restore operation is already in progress" }, 409);
    }

    try {
      let body: Record<string, unknown>;
      try {
        body = await c.req.json() as Record<string, unknown>;
      } catch {
        return c.json({ error: "Request body must be valid JSON" }, 400);
      }
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return c.json({ error: "Request body must be an object" }, 400);
      }

      // ── Encrypted package restore ─────────────────────────────────────────────
      if (body.source === "encrypted_package") {
        let packagePath: string;
        let password: string;
        try {
          ({ path: packagePath, password } = parseEncryptedPackageRequest(body));
        } catch (err) {
          return c.json({ error: (err as Error).message }, 422);
        }

        const tmpRestoreDir = mkdtempSync(join(tmpdir(), "littleimp-restore-encrypted-"));
        try {
          await extractEncryptedBackupPackage({
            packagePath,
            outputDir: tmpRestoreDir,
            password,
          });

          const restored = await restoreFromBackupDirectory(
            tmpRestoreDir
          );

          return c.json(restoreResult(restored));
        } catch (err) {
          if (err instanceof BackupPackageError || err instanceof BackupVerificationError) {
            return c.json({ error: err.message }, 422);
          }
          const status = (err as { status?: number }).status;
          if (status === 422) return c.json({ error: (err as Error).message }, 422);
          log.error("Encrypted package restore failed", { error: String(err) });
          return c.json({ error: "Encrypted package restore failed" }, 500);
        } finally {
          try { rmSync(tmpRestoreDir, { recursive: true, force: true }); } catch { /* best-effort */ }
        }
      }

      if (body.source === "remote") {
        if (!body.key || typeof body.key !== "string") {
          return c.json({ error: "Field 'key' (string) is required for remote restore" }, 422);
        }

        const s3cfg = getS3Config();
        if (!s3ConfigPresent(s3cfg)) {
          return c.json({ error: "S3 is not configured" }, 422);
        }

        const s3Key = body.key as string;

        // Validate that the key is within the configured prefix and points to a snapshot file.
        // This prevents an operator script from accidentally restoring an arbitrary S3 object.
        if (!s3Key.startsWith(s3cfg.prefix)) {
          return c.json({ error: `Key must be within the configured prefix: ${s3cfg.prefix}` }, 422);
        }
        if (!s3Key.endsWith("/snapshot.db")) {
          return c.json({ error: "Key must point to a snapshot.db file (e.g. prefix/timestamp/snapshot.db)" }, 422);
        }

        const allowUnsafeNoChecksum = body.allow_unsafe_no_checksum === true;
        if (allowUnsafeNoChecksum) {
          return c.json(
            {
              error:
                "allow_unsafe_no_checksum is no longer accepted over the HTTP API. Restore only checksum-verified backups.",
            },
            422
          );
        }
        const tmpRestoreDir = mkdtempSync(join(tmpdir(), "littleimp-restore-"));
        try {
          const snapshotData = await downloadFromS3(s3cfg, s3Key);
          writeFileSync(join(tmpRestoreDir, SNAPSHOT_FILE), snapshotData);

          const checksumKey = s3Key.replace(/\/snapshot\.db$/, "/checksums.sha256");
          let checksumData: Uint8Array;
          try {
            checksumData = await downloadFromS3(s3cfg, checksumKey);
            writeFileSync(join(tmpRestoreDir, CHECKSUM_FILE), checksumData);
          } catch {
            throw statusError("Remote backup checksum file is required");
          }

          // Cached media listed in the checksum file (verified below).
          const remoteMediaFiles = parseChecksumFile(new TextDecoder().decode(checksumData))
            .map((entry) => entry.relativePath)
            .filter(isBackupMediaPath);
          const remoteBackupPrefix = s3Key.replace(/snapshot\.db$/, "");
          for (const relativePath of remoteMediaFiles) {
            let mediaData: Uint8Array;
            try {
              mediaData = await downloadFromS3(s3cfg, `${remoteBackupPrefix}${relativePath}`);
            } catch {
              throw statusError(`Remote backup media file is missing: ${relativePath}`);
            }
            const target = join(tmpRestoreDir, relativePath);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, mediaData);
          }

          const manifestKey = s3Key.replace(/\/snapshot\.db$/, "/manifest.json");
          try {
            const manifestData = await downloadFromS3(s3cfg, manifestKey);
            writeFileSync(join(tmpRestoreDir, MANIFEST_FILE), manifestData);
          } catch {
            throw statusError("Remote backup manifest is required");
          }

          const settingsKey = s3Key.replace(/\/snapshot\.db$/, "/data/settings.json");
          try {
            const settingsData = await downloadFromS3(s3cfg, settingsKey);
            mkdirSync(join(tmpRestoreDir, "data"), { recursive: true });
            writeFileSync(join(tmpRestoreDir, SETTINGS_FILE), settingsData);
          } catch {
            log.warn("Remote restore: settings file not found on S3", { settingsKey });
          }

          const restored = await restoreFromBackupDirectory(
            tmpRestoreDir,
            { allowUnsafeNoChecksum: false }
          );

          return c.json(restoreResult(restored));
        } catch (err) {
          const status = (err as { status?: number }).status;
          if (status === 422) return c.json({ error: (err as Error).message }, 422);
          log.error("Remote restore failed", { error: String(err) });
          return c.json({ error: "Remote restore failed" }, 500);
        } finally {
          try { rmSync(tmpRestoreDir, { recursive: true, force: true }); } catch { /* best-effort */ }
        }
      }

      // ── Local restore ─────────────────────────────────────────────────────────
      let name: string;
      let backupPath: string;
      try {
        name = parseLocalBackupName(body);
        backupPath = resolveLocalBackupPath(name);
      } catch (err) {
        return c.json({ error: (err as Error).message }, 422);
      }

      const snapshotPath = join(backupPath, "snapshot.db");
      const manifestPath = join(backupPath, "manifest.json");
      const checksumPath = join(backupPath, "checksums.sha256");

      try { statSync(backupPath); } catch {
        return c.json({ error: "Backup not found" }, 422);
      }

      if (!existsSync(snapshotPath) || !existsSync(manifestPath)) {
        return c.json({ error: "Backup directory is missing snapshot.db or manifest.json" }, 422);
      }

      try {
        if (body.allow_unsafe_no_checksum === true) {
          return c.json(
            {
              error:
                "allow_unsafe_no_checksum is no longer accepted over the HTTP API. Restore only checksum-verified backups.",
            },
            422
          );
        }
        if (!existsSync(checksumPath)) {
          return c.json({ error: "Backup checksum file is required" }, 422);
        }

        const restored = await restoreFromBackupDirectory(
          backupPath,
          { allowUnsafeNoChecksum: false }
        );
        return c.json(restoreResult(restored));
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status === 422) return c.json({ error: (err as Error).message }, 422);
        log.error("Restore failed: could not overwrite database", { error: String(err) });
        return c.json({ error: "Failed to replace database file" }, 500);
      }
    } finally {
      releaseBackupLock();
    }
  });

  /**
   * POST /settings/test-s3
   * Tests the S3 connection using the current backup.s3 settings.
   * Returns 200 on success or 422 with error details on failure.
   */
  router.post("/settings/test-s3", async (c) => {
    const s3cfg = getS3Config();
    if (!s3ConfigPresent(s3cfg)) {
      return c.json({ error: "S3 is not configured (bucket, access_key, and secret_key are required)" }, 422);
    }
    try {
      await testS3Connection(s3cfg);
      return c.json({ ok: true, message: "S3 connection successful" });
    } catch (err) {
      log.warn("S3 connection test failed", { error: String(err) });
      return c.json({ error: `S3 connection failed: ${sanitizeUpstreamError(err)}` }, 422);
    }
  });

  return router;
}
