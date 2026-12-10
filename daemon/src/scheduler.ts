import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { dirname } from "path";
import { log } from "./logger.js";

export interface ScheduledTaskOptions {
  /**
   * Persist the task's last run time (requires a scheduler `statePath`) and
   * fire it once `intervalMs` has elapsed since that time, counted across
   * daemon restarts. Without this a daily task would never run on a machine
   * that restarts the daemon more often than once a day.
   */
  persistLastRun?: boolean;
  /**
   * Persisted tasks only: when the task has no recorded run yet (first start
   * with this task), fire it after this delay instead of a full interval.
   */
  firstRunDelayMs?: number;
}

/** Task body. The signal aborts when the scheduler stops; long tasks should check it. */
export type ScheduledTaskFn = (signal: AbortSignal) => void | Promise<void>;

interface ScheduledTask {
  name: string;
  intervalMs: number;
  fn: ScheduledTaskFn;
  persistLastRun: boolean;
  firstRunDelayMs: number | null;
  timer: ReturnType<typeof setInterval> | null;
  currentRun: Promise<void> | null;
}

export interface SchedulerOptions {
  /** JSON file storing last-run times of persisted tasks. */
  statePath?: string;
  /** How often persisted tasks are checked for being due. Default: 60s. */
  checkIntervalMs?: number;
  /** Clock override for tests. */
  now?: () => number;
}

type SchedulerState = Record<string, { last_run_at: string }>;

/**
 * Runs named recurring tasks. Plain tasks fire every `intervalMs` from start;
 * persisted tasks fire when `intervalMs` has elapsed since their last
 * recorded run (seeded with the first start time), checked periodically.
 */
export class Scheduler {
  private tasks = new Map<string, ScheduledTask>();
  private started = false;
  private readonly statePath: string | null;
  private readonly checkIntervalMs: number;
  private readonly now: () => number;
  private state: SchedulerState = {};
  private stopController = new AbortController();

  constructor(options: SchedulerOptions = {}) {
    this.statePath = options.statePath ?? null;
    this.checkIntervalMs = options.checkIntervalMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  register(
    name: string,
    intervalMs: number,
    fn: ScheduledTaskFn,
    options: ScheduledTaskOptions = {}
  ): void {
    if (this.started) {
      throw new Error(
        `Scheduler.register("${name}") called after start() — task would never run`
      );
    }
    if (this.tasks.has(name)) {
      log.warn("Scheduler task already registered — skipping", { name });
      return;
    }
    this.tasks.set(name, {
      name,
      intervalMs,
      fn,
      persistLastRun: options.persistLastRun === true && this.statePath !== null,
      firstRunDelayMs:
        options.firstRunDelayMs !== undefined && options.firstRunDelayMs >= 0
          ? Math.min(options.firstRunDelayMs, intervalMs)
          : null,
      timer: null,
      currentRun: null,
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopController = new AbortController();
    this.state = this.loadState();
    let stateChanged = false;
    for (const task of this.tasks.values()) {
      if (task.persistLastRun) {
        if (!this.lastRunAt(task.name)) {
          // First start with this task: count the interval from now, or back-date
          // the seed so the first run happens after firstRunDelayMs.
          const seed =
            task.firstRunDelayMs === null
              ? this.now()
              : this.now() - task.intervalMs + task.firstRunDelayMs;
          this.state[task.name] = { last_run_at: new Date(seed).toISOString() };
          stateChanged = true;
        }
        const check = () => {
          if (task.currentRun) return;
          const last = this.lastRunAt(task.name) ?? 0;
          if (this.now() - last < task.intervalMs) return;
          this.state[task.name] = { last_run_at: new Date(this.now()).toISOString() };
          this.saveState();
          this.runTask(task);
        };
        task.timer = setInterval(check, Math.min(this.checkIntervalMs, task.intervalMs));
        // Catch up an overdue task right away instead of waiting a full tick.
        check();
      } else {
        task.timer = setInterval(() => this.runTask(task), task.intervalMs);
      }
    }
    if (stateChanged) this.saveState();
    log.info("Scheduler started", { tasks: [...this.tasks.keys()] });
  }

  private runTask(task: ScheduledTask): void {
    const ts = new Date().toISOString();
    log.info("Scheduler task running", { name: task.name, ts });
    task.currentRun = Promise.resolve()
      .then(() => task.fn(this.stopController.signal))
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        log.error("Scheduler task error", { name: task.name, error: msg });
      })
      .finally(() => {
        task.currentRun = null;
      });
  }

  private lastRunAt(name: string): number | null {
    const raw = this.state[name]?.last_run_at;
    if (!raw) return null;
    const time = Date.parse(raw);
    return Number.isFinite(time) ? time : null;
  }

  private loadState(): SchedulerState {
    if (!this.statePath || !existsSync(this.statePath)) return {};
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, "utf8")) as unknown;
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as SchedulerState)
        : {};
    } catch (err) {
      log.warn("Scheduler state unreadable; starting fresh", { error: String(err) });
      return {};
    }
  }

  private saveState(): void {
    if (!this.statePath) return;
    const tmp = `${this.statePath}.tmp-${process.pid}`;
    try {
      mkdirSync(dirname(this.statePath), { recursive: true });
      writeFileSync(tmp, JSON.stringify(this.state, null, 2), { encoding: "utf8", mode: 0o600 });
      renameSync(tmp, this.statePath);
    } catch (err) {
      try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
      log.warn("Scheduler state could not be saved", { error: String(err) });
    }
  }

  /**
   * Clears all timers, aborts the signal passed to running tasks and waits for
   * them to finish.
   */
  async stop(): Promise<void> {
    this.stopController.abort();
    for (const task of this.tasks.values()) {
      if (task.timer) {
        clearInterval(task.timer);
        task.timer = null;
      }
    }
    // Await any tasks currently mid-execution
    const inFlight = [...this.tasks.values()]
      .map((t) => t.currentRun)
      .filter((p): p is Promise<void> => p !== null);
    if (inFlight.length > 0) {
      log.info("Scheduler waiting for in-flight tasks…", { count: inFlight.length });
      await Promise.allSettled(inFlight);
    }
    this.started = false;
    log.info("Scheduler stopped");
  }
}
