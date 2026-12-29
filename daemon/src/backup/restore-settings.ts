import { accessSync, constants as fsConstants, statSync } from "fs";
import { validateSettingsPatch, type Settings } from "../settings.js";

/**
 * Settings restore policy: a restore replaces the library but keeps this
 * machine's backup setup. The backup destination, the schedule and the S3
 * connection fields come from the backup only when they are unset here, and an
 * empty string or `false` from the backup never overwrites a set value. Other
 * portable settings (AI, app) are restored, except sub-trees that fail
 * validation: those are dropped with a warning instead of failing the restore.
 */

type RawRecord = Record<string, unknown>;

export interface RestoredSettingsPlan {
  /** Patch to pass to settingsManager.write(), or null when the backup has no settings. */
  patch: RawRecord | null;
  /** Set only when the settings file as a whole is unusable (not an object). */
  error: string | null;
  /** Human-readable notes about kept or skipped machine-local fields (for logs). */
  notes: string[];
  /** Invalid portable settings that were dropped; reported in the restore result. */
  warnings: string[];
}

/** Portable sections validated key by key, so one bad value drops only its own sub-tree. */
const PORTABLE_SECTIONS = ["ai", "app"] as const;

/**
 * Removes every portable sub-tree (`ai.<key>`, `app.<key>`) that fails
 * validation, recording a warning for each, so the rest is still restored.
 */
function dropInvalidPortableSettings(patch: RawRecord, warnings: string[]): void {
  for (const section of PORTABLE_SECTIONS) {
    if (!(section in patch)) continue;
    const value = patch[section];
    if (!isPlainObject(value)) {
      delete patch[section];
      warnings.push(`Skipped the backup's \`${section}\` settings: \`${section}\` must be an object`);
      continue;
    }
    for (const key of Object.keys(value)) {
      const error = validateSettingsPatch({ [section]: { [key]: value[key] } });
      if (error) {
        delete value[key];
        warnings.push(`Skipped the backup's \`${section}.${key}\` settings: ${error}`);
      }
    }
  }
}

const SCHEDULE_ENV_VARS = ["BACKUP_SCHEDULE_ENABLED", "BACKUP_SCHEDULE_CRON", "BACKUP_RETENTION_COUNT"] as const;
const S3_CONNECTION_FIELDS = ["endpoint", "bucket", "region", "prefix"] as const;

function isPlainObject(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isWritableDirectory(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false;
    accessSync(path, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds the settings patch a restore applies, given the backup's portable
 * settings, this machine's effective settings and its raw config.json overrides.
 */
export function planRestoredSettings(
  incoming: unknown,
  current: Settings,
  overrides: RawRecord,
  env: Record<string, string | undefined> = process.env
): RestoredSettingsPlan {
  const notes: string[] = [];
  const warnings: string[] = [];
  if (!isPlainObject(incoming)) {
    return { patch: null, error: "Settings patch must be an object", notes, warnings };
  }

  const patch: RawRecord = structuredClone(incoming);
  const incomingBackup = isPlainObject(incoming.backup) ? incoming.backup : {};
  delete patch.backup;
  const backupPatch: RawRecord = {};

  // Destination folder: single field, machine specific.
  const incomingLocal = isPlainObject(incomingBackup.local) ? incomingBackup.local : {};
  const incomingDestination = incomingLocal.destination_path;
  if (nonEmptyString(current.backup.local.destination_path)) {
    if (nonEmptyString(incomingDestination)) notes.push("Kept this device's backup destination");
  } else if (nonEmptyString(incomingDestination)) {
    const candidate = { local: { destination_path: incomingDestination } };
    if (validateSettingsPatch({ backup: candidate }) !== null) {
      notes.push("Skipped the backup's destination folder: it is not a valid path");
    } else if (!isWritableDirectory(incomingDestination)) {
      notes.push("Skipped the backup's destination folder: it does not exist or is not writable on this device");
    } else {
      backupPatch.local = candidate.local;
    }
  }

  // Schedule: treated as one group so a restored cron never mixes with a local one.
  const overrideBackup = isPlainObject(overrides.backup) ? overrides.backup : {};
  const scheduleSetHere =
    current.backup.schedule.enabled ||
    (isPlainObject(overrideBackup.schedule) && Object.keys(overrideBackup.schedule).length > 0) ||
    SCHEDULE_ENV_VARS.some((name) => env[name] !== undefined);
  const incomingSchedule = isPlainObject(incomingBackup.schedule) ? incomingBackup.schedule : {};
  if (scheduleSetHere) {
    if (Object.keys(incomingSchedule).length > 0) notes.push("Kept this device's backup schedule");
  } else {
    const schedule: RawRecord = {};
    if (incomingSchedule.enabled === true) schedule.enabled = true;
    if (nonEmptyString(incomingSchedule.cron)) schedule.cron = incomingSchedule.cron;
    if (typeof incomingSchedule.retention_count === "number") {
      schedule.retention_count = incomingSchedule.retention_count;
    }
    if (Object.keys(schedule).length > 0) {
      const error = validateSettingsPatch({ backup: { schedule } });
      if (error) notes.push(`Skipped the backup's schedule: ${error}`);
      else backupPatch.schedule = schedule;
    }
  }

  // S3 connection: one group, so a restored region or prefix never lands on a
  // bucket configured here. Credentials are never part of a backup.
  const s3SetHere = nonEmptyString(current.backup.s3.bucket) || nonEmptyString(current.backup.s3.endpoint);
  const incomingS3 = isPlainObject(incomingBackup.s3) ? incomingBackup.s3 : {};
  if (s3SetHere) {
    if (nonEmptyString(incomingS3.bucket) || nonEmptyString(incomingS3.endpoint)) {
      notes.push("Kept this device's S3 settings");
    }
  } else {
    const s3: RawRecord = {};
    for (const field of S3_CONNECTION_FIELDS) {
      if (nonEmptyString(incomingS3[field])) s3[field] = incomingS3[field];
    }
    if (Object.keys(s3).length > 0) {
      const error = validateSettingsPatch({ backup: { s3 } });
      if (error) notes.push(`Skipped the backup's S3 settings: ${error}`);
      else backupPatch.s3 = s3;
    }
  }

  if (Object.keys(backupPatch).length > 0) patch.backup = backupPatch;

  dropInvalidPortableSettings(patch, warnings);
  // Every remaining sub-tree validated on its own; this guards cross-field rules.
  const remainingError = validateSettingsPatch(patch);
  if (remainingError) {
    warnings.push(`Skipped the backup's settings: ${remainingError}`);
    return { patch: null, error: null, notes, warnings };
  }
  return { patch, error: null, notes, warnings };
}
