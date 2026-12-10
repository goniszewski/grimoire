/**
 * Media-cache handling for backups and restores.
 *
 * bookmark_media.cache_path values are relative to DATA_DIR
 * (e.g. "media-cache/bookmarks/<id>/<file>"). Backups store the referenced
 * files under the same relative path inside the backup directory, so the
 * checksum file, S3 upload and encrypted package cover them like any other
 * backup file.
 */

import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "fs";
import { Buffer } from "buffer";
import { dirname, isAbsolute, join, resolve, sep } from "path";
import { log } from "../logger.js";

export const MEDIA_CACHE_PREFIX = "media-cache/";

/** True for a safe relative path inside the media cache ("media-cache/..."). */
export function isBackupMediaPath(relativePath: string): boolean {
  return (
    relativePath.startsWith(MEDIA_CACHE_PREFIX) &&
    !relativePath.includes("\\") &&
    !relativePath.split("/").includes("..") &&
    !isAbsolute(relativePath)
  );
}

function resolveInside(root: string, relativePath: string): string | null {
  const base = resolve(root);
  const absolute = resolve(base, relativePath);
  if (!absolute.startsWith(`${base}${sep}`)) return null;
  return absolute;
}

export interface BackupMediaResult {
  /** Relative paths stored in the backup. */
  files: string[];
  /** SHA-256 of linked files, known before the link was made (saves a re-read). */
  hashes: Map<string, string>;
  /** Files hard-linked from the previous snapshot instead of copied. */
  linked: number;
  /** Files that could not be read or copied; the backup is kept without them. */
  skipped: number;
}

async function sha256Of(path: string): Promise<string> {
  const hashBuf = await crypto.subtle.digest("SHA-256", await Bun.file(path).arrayBuffer());
  return Buffer.from(hashBuf).toString("hex");
}

/**
 * Stores every media file referenced by the snapshot's bookmark_media rows
 * from `dataDir` into `backupDir`. Returns the relative paths stored.
 *
 * - Missing source files are skipped (they are already lost from the cache).
 * - A file that cannot be read or copied is skipped and counted, so one bad
 *   file never discards the database backup.
 * - A file whose content matches the same path in `previous` (the newest
 *   earlier snapshot and its recorded checksums) and whose previous copy
 *   still hashes to that content is hard-linked instead of copied; when linking fails (other device, no hard-link support) it is
 *   copied.
 */
export async function copyBackupMedia(
  snapshotPath: string,
  dataDir: string,
  backupDir: string,
  previous?: { dir: string; checksums: Map<string, string> } | null
): Promise<BackupMediaResult> {
  const snapshot = new Database(snapshotPath, { readonly: true });
  let cachePaths: string[];
  try {
    cachePaths = snapshot
      .query<{ cache_path: string }, []>("SELECT DISTINCT cache_path FROM bookmark_media")
      .all()
      .map((row) => row.cache_path);
  } catch {
    // Older schema without bookmark_media.
    cachePaths = [];
  } finally {
    snapshot.close();
  }

  const result: BackupMediaResult = { files: [], hashes: new Map(), linked: 0, skipped: 0 };
  let missing = 0;
  // Code-unit order, not locale order: the result must not depend on the host locale.
  const sortedPaths = cachePaths.sort((a, b) => Number(a > b) - Number(a < b));
  for (const cachePath of sortedPaths) {
    const relativePath = cachePath.split(sep).join("/");
    if (!isBackupMediaPath(relativePath)) continue;
    const source = resolveInside(dataDir, relativePath);
    const target = resolveInside(backupDir, relativePath);
    if (!source || !target) continue;
    let sourceSize: number;
    try {
      const st = statSync(source);
      if (!st.isFile()) continue;
      sourceSize = st.size;
    } catch {
      missing++;
      continue;
    }
    try {
      mkdirSync(dirname(target), { recursive: true });
      if (!(await linkFromPrevious(previous, relativePath, source, sourceSize, target, result))) {
        copyFileSync(source, target);
      }
      result.files.push(relativePath);
    } catch (err) {
      result.skipped++;
      log.warn("Backup: could not copy a cached media file; it is not in this backup", {
        path: relativePath,
        error: String(err),
      });
      try { rmSync(target, { force: true }); } catch { /* best-effort */ }
    }
  }
  if (missing > 0) {
    log.warn("Backup: some cached media files were missing and were not backed up", { missing });
  }
  return result;
}

async function linkFromPrevious(
  previous: { dir: string; checksums: Map<string, string> } | null | undefined,
  relativePath: string,
  source: string,
  sourceSize: number,
  target: string,
  result: BackupMediaResult
): Promise<boolean> {
  const recordedHash = previous?.checksums.get(relativePath);
  if (!previous || !recordedHash) return false;
  const previousFile = resolveInside(previous.dir, relativePath);
  if (!previousFile) return false;
  try {
    if (statSync(previousFile).size !== sourceSize) return false;
  } catch {
    return false;
  }
  const sourceHash = await sha256Of(source);
  if (sourceHash !== recordedHash) return false;
  // The previous file may have changed since its checksum was recorded (a
  // synced folder, manual edits); link only when its content still matches.
  try {
    if ((await sha256Of(previousFile)) !== sourceHash) return false;
  } catch {
    return false;
  }
  try {
    linkSync(previousFile, target);
  } catch {
    return false;
  }
  result.hashes.set(relativePath, sourceHash);
  result.linked++;
  return true;
}

/** Moves `source` to `target` unless the target already exists. */
function moveIntoRollback(source: string, target: string): void {
  if (existsSync(target)) return;
  mkdirSync(dirname(target), { recursive: true });
  renameSync(source, target);
}

/**
 * Applies the media side of a restore:
 * 1. Media directories for bookmarks that are absent from the restored
 *    database are moved into the rollback directory. The daemon deletes such
 *    orphan directories on its next start, so without this step rolling back
 *    the database could not bring their media back.
 * 2. Media files from the backup are copied into the live cache. A live file
 *    that would be overwritten is moved into the rollback directory first.
 *
 * Best-effort: failures are logged and do not undo the database restore.
 */
export function applyRestoredMedia(options: {
  dataDir: string;
  rollbackPath: string;
  restoredBookmarkIds: Set<string>;
  backupRoot: string;
  backupMediaFiles: string[];
}): { moved_to_rollback: number; restored_files: number } {
  const { dataDir, rollbackPath, restoredBookmarkIds, backupRoot, backupMediaFiles } = options;
  let movedToRollback = 0;
  let restoredFiles = 0;

  const liveBookmarksDir = join(dataDir, "media-cache", "bookmarks");
  let liveIds: string[] = [];
  try {
    liveIds = readdirSync(liveBookmarksDir);
  } catch {
    liveIds = [];
  }
  for (const id of liveIds) {
    if (!id || id.startsWith(".") || restoredBookmarkIds.has(id)) continue;
    try {
      moveIntoRollback(join(liveBookmarksDir, id), join(rollbackPath, "media-cache", "bookmarks", id));
      movedToRollback++;
    } catch (err) {
      log.warn("Restore: could not move orphaned media into the rollback directory", {
        bookmarkId: id,
        error: String(err),
      });
    }
  }

  for (const relativePath of backupMediaFiles) {
    if (!isBackupMediaPath(relativePath)) continue;
    const source = resolveInside(backupRoot, relativePath);
    const target = resolveInside(dataDir, relativePath);
    const rollbackTarget = resolveInside(rollbackPath, relativePath);
    if (!source || !target || !rollbackTarget || !existsSync(source)) continue;
    try {
      if (existsSync(target)) moveIntoRollback(target, rollbackTarget);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
      restoredFiles++;
    } catch (err) {
      log.warn("Restore: could not restore a cached media file", {
        path: relativePath,
        error: String(err),
      });
    }
  }

  return { moved_to_rollback: movedToRollback, restored_files: restoredFiles };
}

// ─── Portable copies (encrypted package, S3 upload) ───────────────────────────

/**
 * Upper bound for a portable copy of a backup. Encrypted packages are built
 * and encrypted in memory and S3 objects are uploaded whole, so cached media is
 * included only while the whole copy stays within this size; above it the
 * copy carries the database and settings only and reports `media_omitted`.
 */
export const PORTABLE_BACKUP_MEDIA_CAP_BYTES = 512 * 1024 * 1024;

export const MEDIA_OMITTED_WARNING =
  "Cached media was left out because the backup is larger than 512 MiB; the local snapshot still has it.";

/** True when `relativePaths` (inside `rootDir`) together exceed the portable cap. */
export function exceedsPortableMediaCap(
  rootDir: string,
  relativePaths: string[],
  capBytes: number = PORTABLE_BACKUP_MEDIA_CAP_BYTES
): boolean {
  let total = 0;
  for (const relativePath of relativePaths) {
    const absolute = resolveInside(rootDir, relativePath);
    if (!absolute) continue;
    try {
      total += statSync(absolute).size;
    } catch {
      continue;
    }
    if (total > capBytes) return true;
  }
  return false;
}

/** checksums.sha256 contents without the media entries. */
export function checksumsWithoutMedia(contents: string): string {
  const lines = contents
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .filter((line) => {
      const match = line.match(/^[a-fA-F0-9]{64}\s{2}(.+)$/);
      return !match || !isBackupMediaPath(match[1]);
    });
  return `${lines.join("\n")}\n`;
}

/** manifest.json contents without media in included_files, marked media_omitted. */
export function manifestWithoutMedia(contents: string): string {
  const manifest = JSON.parse(contents) as Record<string, unknown>;
  if (Array.isArray(manifest.included_files)) {
    manifest.included_files = manifest.included_files.filter(
      (file) => typeof file !== "string" || !isBackupMediaPath(file)
    );
  }
  manifest.media_omitted = true;
  return JSON.stringify(manifest, null, 2);
}
