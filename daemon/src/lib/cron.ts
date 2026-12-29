/**
 * Minimal 5-part cron expression support: "minute hour day-of-month month day-of-week".
 *
 * Each field accepts numbers, "*", ranges ("1-5"), steps ("*\/6", "0-30/10",
 * "5/15") and comma lists of those. Day-of-week accepts 0-7 (0 and 7 = Sunday).
 * Named months/days and the non-standard L/W/# extensions are not supported;
 * parseCron() returns null for them so callers can reject the expression.
 *
 * As in standard cron, when both day-of-month and day-of-week are restricted a
 * day matches if EITHER matches.
 */

export interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domRestricted: boolean;
  dowRestricted: boolean;
}

function parseField(field: string, min: number, max: number): Set<number> | null {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const match = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!match) return null;
    const [, range, stepStr] = match;
    let start: number;
    let end: number;
    if (range === "*") {
      start = min;
      end = max;
    } else if (range.includes("-")) {
      const [a, b] = range.split("-").map((n) => parseInt(n, 10));
      start = a;
      end = b;
    } else {
      start = parseInt(range, 10);
      // "5/15" means "from 5 to max every 15".
      end = stepStr !== undefined ? max : start;
    }
    const step = stepStr !== undefined ? parseInt(stepStr, 10) : 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(step)) return null;
    if (step < 1 || start < min || end > max || start > end) return null;
    for (let v = start; v <= end; v += step) values.add(v);
  }
  return values.size > 0 ? values : null;
}

/** Parses a 5-part cron expression, or returns null when it is not supported. */
export function parseCron(cron: string): ParsedCron | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minuteStr, hourStr, domStr, monthStr, dowStr] = parts;

  const minutes = parseField(minuteStr, 0, 59);
  const hours = parseField(hourStr, 0, 23);
  const daysOfMonth = parseField(domStr, 1, 31);
  const months = parseField(monthStr, 1, 12);
  const rawDow = parseField(dowStr, 0, 7);
  if (!minutes || !hours || !daysOfMonth || !months || !rawDow) return null;

  const daysOfWeek = new Set([...rawDow].map((d) => (d === 7 ? 0 : d)));
  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domRestricted: !domStr.startsWith("*"),
    dowRestricted: !dowStr.startsWith("*"),
  };
}

export function isValidCron(cron: string): boolean {
  return parseCron(cron) !== null;
}

function dayMatches(parsed: ParsedCron, date: Date): boolean {
  if (!parsed.months.has(date.getMonth() + 1)) return false;
  const domMatch = parsed.daysOfMonth.has(date.getDate());
  const dowMatch = parsed.daysOfWeek.has(date.getDay());
  if (parsed.domRestricted && parsed.dowRestricted) return domMatch || dowMatch;
  return domMatch && dowMatch;
}

/** Search horizon: long enough for leap-day schedules (Feb 29 recurs within 8 years). */
const MAX_DAYS_AHEAD = 366 * 8;

/**
 * Returns the first time strictly after `after` (local time, minute precision)
 * that matches the cron expression, or null if the expression is invalid or
 * never fires (e.g. "0 0 31 2 *").
 */
export function nextCronRunAt(cron: string, after: Date = new Date()): Date | null {
  const parsed = parseCron(cron);
  if (!parsed) return null;

  const sortedHours = [...parsed.hours].sort((a, b) => a - b);
  const sortedMinutes = [...parsed.minutes].sort((a, b) => a - b);

  // Start at the next whole minute after `after`. Computed from the epoch
  // because local-time setters jump back an hour during a repeated DST hour.
  const start = new Date((Math.floor(after.getTime() / 60_000) + 1) * 60_000);

  const day = new Date(start);
  day.setHours(0, 0, 0, 0);
  for (let i = 0; i < MAX_DAYS_AHEAD; i++) {
    if (dayMatches(parsed, day)) {
      const sameDayAsStart = i === 0;
      for (const hour of sortedHours) {
        if (sameDayAsStart && hour < start.getHours()) continue;
        for (const minute of sortedMinutes) {
          const candidate = new Date(day);
          candidate.setHours(hour, minute, 0, 0);
          // DST gaps can shift the wall-clock hour; require an exact match.
          if (candidate.getHours() !== hour || candidate.getMinutes() !== minute) continue;
          if (candidate >= start) return candidate;
        }
      }
    }
    day.setDate(day.getDate() + 1);
    day.setHours(0, 0, 0, 0);
  }
  return null;
}

// ─── Backup schedule validation ───────────────────────────────────────────────

/** Schedule used when the saved backup cron cannot be used: daily at 03:00 local time. */
export const FALLBACK_BACKUP_CRON = "0 3 * * *";

/**
 * Returns why `cron` cannot be used as a backup schedule, or null when it can.
 * Rejects unsupported syntax, schedules that never fire, and schedules that
 * fire more often than hourly (any minute field matching more than one minute
 * runs at least twice within some hour).
 */
export function backupCronError(cron: unknown): string | null {
  if (typeof cron !== "string" || !cron.trim()) return "it must be a non-empty string";
  const parsed = parseCron(cron);
  if (!parsed) {
    return "it must be a 5-part numeric cron expression (e.g. \"0 3 * * *\"); supported field syntax: *, n, a-b, */n, lists";
  }
  if (parsed.minutes.size > 1) {
    return "backups can run at most once per hour; use a single minute value (e.g. \"0 * * * *\")";
  }
  if (nextCronRunAt(cron) === null) return "it never fires";
  return null;
}

/**
 * The cron the scheduler actually uses. An unusable saved cron (hand-edited
 * config.json, BACKUP_SCHEDULE_CRON, or saved by an older version) does not
 * stop backups: they fall back to a daily run at 03:00 and `error` says so.
 */
export function effectiveBackupCron(cron: unknown): { cron: string; error: string | null } {
  const reason = backupCronError(cron);
  if (!reason) return { cron: cron as string, error: null };
  return {
    cron: FALLBACK_BACKUP_CRON,
    error: `Saved backup schedule ${JSON.stringify(cron)} cannot be used: ${reason}. Backups run daily at 03:00 local time until it is fixed.`,
  };
}
