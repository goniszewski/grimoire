import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Scheduler } from "../scheduler.js";

describe("Scheduler persisted tasks", () => {
  let dir: string;
  let statePath: string;
  let scheduler: Scheduler | null = null;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "littleimp-scheduler-"));
    statePath = join(dir, "scheduler-state.json");
  });

  afterEach(async () => {
    await scheduler?.stop();
    scheduler = null;
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs an overdue task at start, counting time across restarts", async () => {
    const day = 24 * 60 * 60_000;
    writeFileSync(
      statePath,
      JSON.stringify({ purge: { last_run_at: new Date(Date.now() - day - 1000).toISOString() } })
    );
    let runs = 0;
    scheduler = new Scheduler({ statePath, checkIntervalMs: 10 });
    scheduler.register("purge", day, () => { runs++; }, { persistLastRun: true });
    scheduler.start();
    await Bun.sleep(30);
    expect(runs).toBe(1);
    const state = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, { last_run_at: string }>;
    expect(Date.now() - Date.parse(state.purge.last_run_at)).toBeLessThan(5_000);
  });

  it("does not run a task that is not yet due and seeds its last run on first start", async () => {
    let runs = 0;
    scheduler = new Scheduler({ statePath, checkIntervalMs: 10 });
    scheduler.register("agent", 60 * 60_000, () => { runs++; }, { persistLastRun: true });
    scheduler.start();
    await Bun.sleep(30);
    expect(runs).toBe(0);
    const state = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, { last_run_at: string }>;
    expect(state.agent.last_run_at).toBeString();
  });

  it("fires a persisted task once the interval elapses while running", async () => {
    let runs = 0;
    scheduler = new Scheduler({ statePath, checkIntervalMs: 5 });
    scheduler.register("short", 20, () => { runs++; }, { persistLastRun: true });
    scheduler.start();
    await Bun.sleep(80);
    expect(runs).toBeGreaterThanOrEqual(2);
  });

  it("fires a never-run persisted task after firstRunDelayMs instead of a full interval", async () => {
    let runs = 0;
    scheduler = new Scheduler({ statePath, checkIntervalMs: 5 });
    scheduler.register("retention", 24 * 60 * 60_000, () => { runs++; }, {
      persistLastRun: true,
      firstRunDelayMs: 30,
    });
    scheduler.start();
    expect(runs).toBe(0);
    await Bun.sleep(80);
    expect(runs).toBe(1);
    await Bun.sleep(40);
    expect(runs).toBe(1);
  });

  it("ignores firstRunDelayMs once a run has been recorded", async () => {
    writeFileSync(statePath, JSON.stringify({ retention: { last_run_at: new Date().toISOString() } }));
    let runs = 0;
    scheduler = new Scheduler({ statePath, checkIntervalMs: 5 });
    scheduler.register("retention", 24 * 60 * 60_000, () => { runs++; }, {
      persistLastRun: true,
      firstRunDelayMs: 10,
    });
    scheduler.start();
    await Bun.sleep(50);
    expect(runs).toBe(0);
  });

  it("aborts the signal of a running task on stop so a cooperative task ends early", async () => {
    const day = 24 * 60 * 60_000;
    writeFileSync(statePath, JSON.stringify({ prune: { last_run_at: new Date(Date.now() - day - 1000).toISOString() } }));
    let iterations = 0;
    let sawAbort = false;
    scheduler = new Scheduler({ statePath, checkIntervalMs: 10 });
    scheduler.register(
      "prune",
      day,
      async (signal) => {
        // A long batched task: ~10 s unless it notices the signal.
        for (let i = 0; i < 1_000; i++) {
          if (signal.aborted) {
            sawAbort = true;
            return;
          }
          iterations++;
          await Bun.sleep(10);
        }
      },
      { persistLastRun: true }
    );
    scheduler.start();
    await Bun.sleep(30);
    const started = Date.now();
    await scheduler.stop();
    scheduler = null;
    expect(iterations).toBeGreaterThan(0);
    expect(sawAbort).toBe(true);
    expect(iterations).toBeLessThan(100);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
