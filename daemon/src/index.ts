import { version as VERSION } from "../package.json";
import { Config } from "./config.js";
import { log } from "./logger.js";
import { JobQueue } from "./queue.js";
import { JobWorker } from "./worker.js";
import { Scheduler } from "./scheduler.js";
import { createApp } from "./server.js";
import { getDatabase, closeDatabase } from "./db/database.js";
import { runEmbeddingRefresh, runPipeline } from "./pipeline/pipeline.js";
import { shouldPreserveExistingOnReprocess } from "./pipeline/reprocess-preserve.js";
import { OrganizationAgent } from "./ai/organization-agent.js";
import { BookmarkRepository } from "./db/bookmark-repository.js";
import type { IngestJobPayload, ReprocessJobPayload } from "./types/job.js";
import { join } from "path";
import { createScheduledBackupTask } from "./backup/scheduled.js";
import { BindHostError, resolveBindHost } from "./lib/bind-host.js";

const startTime = new Date();

// --- Initialise components ---
const db = getDatabase(); // opens DB, runs migrations
const queue = new JobQueue(db);
const worker = new JobWorker(queue);
// Last-run times of daily tasks persist here so they fire after 24 h of
// wall-clock time even when the daemon restarts more often than that.
const scheduler = new Scheduler({ statePath: join(Config.DATA_DIR, "scheduler-state.json") });

// --- Register job handlers ---
worker.registerHandler("ingest", async (job) => {
  const payload = job.payload as IngestJobPayload;
  await runPipeline(
    db,
    { bookmarkId: payload.bookmarkId, url: payload.url },
    { preserveExistingContent: payload.preserveExistingContent === true }
  );
});

worker.registerHandler("reprocess", async (job) => {
  const payload = job.payload as ReprocessJobPayload;
  if (payload.mode === "embeddings_only") {
    await runEmbeddingRefresh(db, { bookmarkId: payload.bookmarkId });
    return;
  }

  await runPipeline(
    db,
    { bookmarkId: payload.bookmarkId, url: payload.url },
    {
      replaceAiFields: payload.replaceAiFields,
      preserveExistingContent: shouldPreserveExistingOnReprocess(
        db,
        payload.bookmarkId,
        payload.replaceAiFields
      ),
    }
  );
});

// --- Register scheduled tasks before start() ---
scheduler.register("heartbeat", 60_000, () => {
  log.info("Heartbeat", { uptime: Date.now() - startTime.getTime() });
});

const AGENT_INTERVAL_MS = parseInt(process.env.AGENT_INTERVAL_MS ?? "", 10) || 24 * 60 * 60_000; // default: daily
const agent = new OrganizationAgent(db);
scheduler.register("organization-agent", AGENT_INTERVAL_MS, () => agent.run(), { persistLastRun: true });

const bookmarkRepo = new BookmarkRepository(db, { dataDir: Config.DATA_DIR });
const PURGE_INTERVAL_MS = parseInt(process.env.PURGE_INTERVAL_MS ?? "", 10) || 24 * 60 * 60_000; // default: daily
scheduler.register(
  "trash-purge",
  PURGE_INTERVAL_MS,
  () => {
    const count = bookmarkRepo.purgeExpired(30);
    if (count > 0) log.info("Trash purge: deleted expired bookmarks", { count });
  },
  { persistLastRun: true }
);

// ─── Backup snapshot scheduler ────────────────────────────────────────────────
// Ticks every minute and reads live settings each time, so enabling/disabling
// the schedule, changing the cron expression or the destination folder takes
// effect without a restart. A backup is due when a cron occurrence has passed
// since the newest backup in the destination folder; occurrences missed while
// the daemon was down are caught up. S3 upload runs when configured.
const BACKUP_CHECK_INTERVAL_MS = 60_000;
const runScheduledBackup = createScheduledBackupTask({ db, dataDir: Config.DATA_DIR });
scheduler.register("backup-snapshot", BACKUP_CHECK_INTERVAL_MS, async () => {
  await runScheduledBackup();
});

const app = createApp({ db, queue, startTime, version: VERSION });

// --- Start ---
worker.start();
scheduler.start();

let bindHost: string;
try {
  const resolved = resolveBindHost(Config.HOST);
  bindHost = resolved.host;
  if (resolved.warning) {
    log.warn(resolved.warning, { host: resolved.host });
  }
} catch (err) {
  const message = err instanceof BindHostError ? err.message : String(err);
  log.error(message);
  process.exit(1);
}

const server = Bun.serve({
  fetch: app.fetch,
  port: Config.PORT,
  hostname: bindHost,
});

log.info("littleimpd started", {
  host: bindHost,
  port: Config.PORT,
  dataDir: Config.DATA_DIR,
  version: VERSION,
});

// --- Graceful shutdown ---
async function shutdown(signal: string): Promise<void> {
  log.info(`Received ${signal}, shutting down…`);

  log.info("Shutting down worker…");
  await worker.stop();

  log.info("Shutting down scheduler…");
  await scheduler.stop();

  log.info("Shutting down server…");
  server.stop(true);

  log.info("Closing database…");
  closeDatabase();

  log.info("Shutdown complete");
  process.exit(0);
}

function handleSignal(signal: string): void {
  shutdown(signal).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    log.error("Shutdown error", { signal, error: msg });
    process.exit(1);
  });
}

process.on("SIGTERM", () => handleSignal("SIGTERM"));
process.on("SIGINT",  () => handleSignal("SIGINT"));
