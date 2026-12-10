/**
 * Scheduled backup task.
 *
 * The scheduler ticks this every minute. A backup is due when the cron
 * expression has an occurrence after the newest existing backup (manual or
 * scheduled) that is not in the future. Deriving the last run from the backup
 * folder means the schedule survives daemon restarts and laptop sleep: an
 * occurrence missed while the daemon was down is caught up on the next tick.
 *
 * An unusable saved cron does not stop backups: the task logs the problem once
 * and runs daily at 03:00 local time (see effectiveBackupCron).
 */

import type { Database } from "bun:sqlite";
import { log } from "../logger.js";
import { effectiveBackupCron, nextCronRunAt } from "../lib/cron.js";
import { settingsManager } from "../settings.js";
import {
  applyRetentionPolicy,
  createBackupWithRemote,
  latestBackupCreatedAt,
  resolveBackupsDir,
} from "../routes/backup.js";
import { releaseBackupLock, tryAcquireBackupLock } from "./lock.js";

/** After a failed attempt, wait this long before retrying a due backup. */
export const SCHEDULED_BACKUP_RETRY_MS = 60 * 60_000;

export type ScheduledBackupOutcome = "disabled" | "not_due" | "created" | "failed" | "backoff" | "busy";

/** Pure due-check: is a cron occurrence in (lastBackupAt, now]? */
export function isBackupDue(cron: string, lastBackupAt: Date | null, now: Date): boolean {
  // Never backed up: catch up immediately.
  if (!lastBackupAt) return true;
  const next = nextCronRunAt(cron, lastBackupAt);
  return next !== null && next.getTime() <= now.getTime();
}

export function createScheduledBackupTask(options: {
  db: Database;
  dataDir: string;
  now?: () => Date;
}): () => Promise<ScheduledBackupOutcome> {
  const now = options.now ?? (() => new Date());
  let lastFailureAt: number | null = null;
  let loggedCronError: string | null = null;

  return async () => {
    const schedule = settingsManager.read().backup.schedule;
    if (!schedule.enabled) return "disabled";

    const { cron, error: cronError } = effectiveBackupCron(schedule.cron);
    if (cronError && cronError !== loggedCronError) {
      log.error("Backup schedule: saved cron cannot be used", { cron: schedule.cron, error: cronError });
    }
    loggedCronError = cronError;

    const current = now();
    if (lastFailureAt !== null && current.getTime() - lastFailureAt < SCHEDULED_BACKUP_RETRY_MS) {
      return "backoff";
    }

    // Skip while a manual backup, package or restore runs; the next tick retries.
    if (!tryAcquireBackupLock()) return "busy";
    try {
      const dir = resolveBackupsDir(options.dataDir);
      if (!isBackupDue(cron, latestBackupCreatedAt(dir), current)) return "not_due";

      const result = await createBackupWithRemote(options.db, dir, {
        dataDir: options.dataDir,
        trigger: "scheduled",
      });
      if (result.remote_error) {
        log.warn("Scheduled backup: remote upload failed", { error: result.remote_error });
      }
      const deleted = applyRetentionPolicy(dir, schedule.retention_count);
      if (deleted > 0) log.info("Backup snapshot: retention applied", { deleted });
      lastFailureAt = null;
      return "created";
    } catch (err) {
      lastFailureAt = current.getTime();
      log.error("Backup snapshot: failed", { error: String(err) });
      return "failed";
    } finally {
      releaseBackupLock();
    }
  };
}
