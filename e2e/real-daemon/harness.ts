// e2e/real-daemon/harness.ts
//
// Test harness for TASK-140: spawns a real, isolated Little Imp daemon
// (temporary DATA_DIR, free loopback port, AI disabled) that serves the built
// frontend from dist/. Unlike the mocked suites, no frontend API request is
// intercepted — every call crosses the real frontend -> daemon -> SQLite path.

import { test as base, expect, type Page } from "@playwright/test";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DAEMON_CWD = join(REPO_ROOT, "daemon");
const DAEMON_ENTRY = join(DAEMON_CWD, "src", "index.ts");

const HEALTH_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 5_000;

// Child processes get a constant PATH (never an inherited variable one) and the
// binaries are resolved to absolute paths in the parent, where the real PATH
// is available.
const CONST_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin";

function resolveOnPath(bin: string): string {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!dir) continue;
    const candidate = join(dir, bin);
    if (existsSync(candidate)) return candidate;
  }
  return bin;
}

const BUN_BIN = resolveOnPath("bun");

function childBaseEnv(): NodeJS.ProcessEnv {
  return { PATH: CONST_PATH, HOME: process.env.HOME ?? tmpdir() };
}

export interface RealDaemonHandle {
  baseURL: string;
  port: number;
  rootDir: string;
  dataDir: string;
  daemonLogPath: string;
  /** Set by the diagnostics fixture when a test fails so the temp root survives. */
  keepTempRoot: boolean;
  /** Stop the daemon and start a new process against the same DATA_DIR. */
  restart: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address?.port ?? 0;
      server.close(() => resolvePort(port));
    });
  });
}

async function waitForHealth(port: number, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let lastError = "no attempt made";
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`daemon exited during startup (code ${child.exitCode}, signal ${child.signalCode})`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`daemon did not become healthy on 127.0.0.1:${port} — last error: ${lastError}`);
}

function stopChild(child: ChildProcess | null): Promise<void> {
  return new Promise((resolveStop) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolveStop();
      return;
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      resolveStop();
    });
    child.kill("SIGTERM");
  });
}

function buildFrontend(): void {
  if (process.env.GRIMOIRE_E2E_SKIP_BUILD === "1") return;
  // Same as `npm run build` (which is `vite build`), invoked directly so the
  // child never needs an inherited PATH.
  execFileSync(process.execPath, [join(REPO_ROOT, "node_modules/vite/bin/vite.js"), "build"], {
    cwd: REPO_ROOT,
    stdio: "pipe",
    env: childBaseEnv(),
  });
}

function listDataDirFiles(dataDir: string): string[] {
  try {
    return readdirSync(dataDir);
  } catch {
    return [];
  }
}

const withDaemon = base.extend<Record<string, never>, { realDaemon: RealDaemonHandle }>({
  realDaemon: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern here
    async ({}, use) => {
      buildFrontend();

      const rootDir = mkdtempSync(join(tmpdir(), "grimoire-real-daemon-"));
      const dataDir = join(rootDir, "data");
      const logsDir = join(rootDir, "logs");
      mkdirSync(dataDir, { recursive: true });
      mkdirSync(logsDir, { recursive: true });
      const daemonLogPath = join(logsDir, "daemon.log");
      const logFd = openSync(daemonLogPath, "a");

      const port = await freePort();
      const baseURL = `http://127.0.0.1:${port}`;

      // AI and embeddings stay off: no keys, so enrichment never leaves the
      // machine and bookmark content is fully determined by what the test saves.
      const env: NodeJS.ProcessEnv = {
        ...childBaseEnv(),
        HOST: "127.0.0.1",
        PORT: String(port),
        DATA_DIR: dataDir,
        CORS_ORIGINS: `${baseURL},http://localhost:${port}`,
        LLM_API_KEY: "",
        EMBEDDING_API_KEY: "",
        LOG_FORMAT: "json",
        BACKUP_SCHEDULE_ENABLED: "false",
      };

      let child: ChildProcess | null = null;
      const start = async (): Promise<void> => {
        child = spawn(BUN_BIN, [DAEMON_ENTRY], {
          cwd: DAEMON_CWD,
          env,
          stdio: ["ignore", logFd, logFd],
        });
        await waitForHealth(port, child);
      };
      await start();

      const handle: RealDaemonHandle = {
        baseURL,
        port,
        rootDir,
        dataDir,
        daemonLogPath,
        keepTempRoot: false,
        restart: async () => {
          await stopChild(child);
          child = null;
          await start();
        },
      };

      await use(handle);

      await stopChild(child);
      closeSync(logFd);
      if (!handle.keepTempRoot && process.env.GRIMOIRE_E2E_KEEP_TEMP !== "1") {
        rmSync(rootDir, { recursive: true, force: true });
      }
    },
    { scope: "worker" },
  ],
});

// Attaches daemon logs and the temp-root location to the test report whenever a
// real-daemon test fails, and keeps the temp root on disk for inspection.
export const test = withDaemon.extend({
  daemonDiagnostics: [
    async ({ realDaemon }, use, testInfo) => {
      await use();
      if (testInfo.status === "passed" || testInfo.status === "skipped") return;

      realDaemon.keepTempRoot = true;
      const logTail = readFileSync(realDaemon.daemonLogPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .slice(-300)
        .join("\n");
      await testInfo.attach("real-daemon.log", { body: logTail, contentType: "text/plain" });
      await testInfo.attach("real-daemon-info.json", {
        body: JSON.stringify(
          {
            baseURL: realDaemon.baseURL,
            port: realDaemon.port,
            rootDir: realDaemon.rootDir,
            dataDir: realDaemon.dataDir,
            dataDirFiles: listDataDirFiles(realDaemon.dataDir),
            note: "temp root kept because the test failed; set GRIMOIRE_E2E_KEEP_TEMP=1 to always keep it",
          },
          null,
          2
        ),
        contentType: "application/json",
      });
    },
    { scope: "test", auto: true },
  ],
});

export { expect };

export function uniqueToken(prefix: string): string {
  const random = randomBytes(6).toString("hex");
  return `${prefix}${Date.now().toString(36)}${random}`;
}

/** Navigate to the library, dismissing the first-run guided tour if present. */
export async function openLibrary(page: Page, baseURL: string): Promise<void> {
  await page.goto(`${baseURL}/`);
  const skip = page.getByRole("button", { name: "Skip tour" });
  if (await skip.isVisible().catch(() => false)) {
    await skip.click();
  }
  await expect(
    page.getByRole("button", { name: /add (your first )?bookmark/i }).first()
  ).toBeVisible({ timeout: 15_000 });
}

export async function searchLibrary(page: Page, query: string): Promise<void> {
  await page.getByPlaceholder("Search bookmarks...").fill(query);
}
