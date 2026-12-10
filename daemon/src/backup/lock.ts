/**
 * Process-wide lock for backup and restore work. The HTTP routes and the
 * scheduled backup task share it, so a scheduled snapshot never runs while a
 * restore is replacing the database (or while another backup is being made).
 */

let held = false;

/** Takes the lock; returns false when another backup or restore holds it. */
export function tryAcquireBackupLock(): boolean {
  if (held) return false;
  held = true;
  return true;
}

export function releaseBackupLock(): void {
  held = false;
}

export function isBackupLockHeld(): boolean {
  return held;
}
