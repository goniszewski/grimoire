import { afterEach, describe, expect, it } from "bun:test";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const daemonRoot = join(import.meta.dir, "../../..");
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function writeExecutable(path: string, content: string): Promise<void> {
  await writeFile(path, content);
  await chmod(path, 0o755);
}

type Fixture = {
  root: string;
  repo: string;
  home: string;
  bin: string;
  log: string;
  installDir: string;
  dataDir: string;
};

async function createFixture(os: "linux" | "macos"): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "grimoire-installer-upgrade-"));
  roots.push(root);
  const repo = join(root, "repo");
  const daemon = join(repo, "daemon");
  await mkdir(join(daemon, "platform"), { recursive: true });
  await mkdir(join(daemon, "src"), { recursive: true });
  await cp(join(daemonRoot, "install.sh"), join(daemon, "install.sh"));
  await cp(join(daemonRoot, "platform", "littleimp.service"), join(daemon, "platform", "littleimp.service"));
  await cp(
    join(daemonRoot, "platform", "com.littleimp.daemon.plist"),
    join(daemon, "platform", "com.littleimp.daemon.plist")
  );
  await writeFile(join(daemon, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(join(daemon, "src", "index.ts"), "// new version\n");
  await writeFile(join(daemon, "src", "cli.ts"), "// new cli\n");
  await mkdir(join(repo, "dist"), { recursive: true });
  await writeFile(join(repo, "dist", "index.html"), "<title>new</title>");

  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  const bin = join(root, "bin");
  await mkdir(bin, { recursive: true });
  const log = join(root, "calls.log");

  await writeExecutable(
    join(bin, "bun"),
    `#!/usr/bin/env bash
case "\${1:-}" in
  --version) printf '1.2.3\\n' ;;
  install)
    printf 'bun %s\\n' "$*" >> "${log}"
    if [[ -n "\${FAKE_BUN_INSTALL_FAIL:-}" ]]; then exit 1; fi
    ;;
  *) exit 0 ;;
esac
`
  );
  await writeExecutable(join(bin, "curl"), `#!/usr/bin/env bash\nprintf '{"status":"ok"}\\n'\n`);
  await writeExecutable(join(bin, "uname"), `#!/usr/bin/env bash\nprintf '${os === "macos" ? "Darwin" : "Linux"}\\n'\n`);
  await writeExecutable(
    join(bin, "launchctl"),
    `#!/usr/bin/env bash\nprintf 'launchctl %s\\n' "$*" >> "${log}"\nexit 0\n`
  );
  await writeExecutable(
    join(bin, "systemctl"),
    `#!/usr/bin/env bash
printf 'systemctl %s\\n' "$*" >> "${log}"
if [[ " $* " == *" is-active "* ]]; then exit 3; fi
exit 0
`
  );

  const dataDir = join(home, ".local", "share", "littleimp");
  return { root, repo, home, bin, log, installDir: join(dataDir, "daemon"), dataDir };
}

async function seedPreviousInstall(fx: Fixture): Promise<void> {
  await mkdir(join(fx.installDir, "src"), { recursive: true });
  await writeFile(join(fx.installDir, "src", "index.ts"), "// old version\n");
  await mkdir(join(fx.dataDir, "dist"), { recursive: true });
  await writeFile(join(fx.dataDir, "dist", "index.html"), "<title>old</title>");
}

async function runInstaller(
  fx: Fixture,
  args: string[],
  extraEnv: Record<string, string> = {}
): Promise<{ code: number; out: string; log: string }> {
  const proc = Bun.spawn({
    cmd: ["bash", join(fx.repo, "daemon", "install.sh"), ...args],
    cwd: join(fx.repo, "daemon"),
    env: { ...process.env, HOME: fx.home, XDG_CONFIG_HOME: join(fx.home, ".config"), PATH: `${fx.bin}:${process.env.PATH ?? ""}`, ...extraEnv },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const log = existsSync(fx.log) ? await readFile(fx.log, "utf8") : "";
  return { code, out: `${stdout}\n${stderr}`, log };
}

describe("install.sh upgrade safety", () => {
  it("leaves the running install untouched when dependency install fails", async () => {
    const fx = await createFixture("linux");
    await seedPreviousInstall(fx);

    const result = await runInstaller(fx, ["--upgrade"], { FAKE_BUN_INSTALL_FAIL: "1" });

    expect(result.code).not.toBe(0);
    expect(await readFile(join(fx.installDir, "src", "index.ts"), "utf8")).toBe("// old version\n");
    expect(await readFile(join(fx.dataDir, "dist", "index.html"), "utf8")).toBe("<title>old</title>");
    expect(result.log).not.toContain("systemctl --user stop");
    expect(existsSync(join(fx.dataDir, ".daemon.staging"))).toBe(false);
  });

  it("restores the previous install when a step after the swap fails", async () => {
    const fx = await createFixture("linux");
    await seedPreviousInstall(fx);
    // ~/.local/bin as a regular file makes install_cli fail after the swap.
    await writeFile(join(fx.home, ".local", "bin"), "not a directory");

    const result = await runInstaller(fx, ["--upgrade"]);

    expect(result.code).not.toBe(0);
    expect(result.out).toContain("Previous installation restored");
    expect(await readFile(join(fx.installDir, "src", "index.ts"), "utf8")).toBe("// old version\n");
    expect(await readFile(join(fx.dataDir, "dist", "index.html"), "utf8")).toBe("<title>old</title>");
    expect(existsSync(join(fx.dataDir, ".daemon.previous"))).toBe(false);
  });

  it("swaps in the new version and drops the backup after a healthy start", async () => {
    const fx = await createFixture("linux");
    await seedPreviousInstall(fx);

    const result = await runInstaller(fx, ["--upgrade"]);

    expect(result.code, result.out).toBe(0);
    expect(await readFile(join(fx.installDir, "src", "index.ts"), "utf8")).toBe("// new version\n");
    expect(await readFile(join(fx.dataDir, "dist", "index.html"), "utf8")).toBe("<title>new</title>");
    expect(existsSync(join(fx.dataDir, ".daemon.previous"))).toBe(false);
    expect(existsSync(join(fx.dataDir, ".dist.previous"))).toBe(false);
  });

  it("restarts an already-running Linux unit on a plain re-install", async () => {
    const fx = await createFixture("linux");
    await seedPreviousInstall(fx);

    const result = await runInstaller(fx, []);

    expect(result.code, result.out).toBe(0);
    expect(result.log).toContain("systemctl --user restart littleimpd");
    expect(result.log).not.toContain("systemctl --user start littleimpd");
  });

  it("unloads the KeepAlive LaunchAgent before replacing files on macOS", async () => {
    const fx = await createFixture("macos");
    await seedPreviousInstall(fx);
    const plist = join(fx.home, "Library", "LaunchAgents", "com.littleimp.daemon.plist");
    await mkdir(join(fx.home, "Library", "LaunchAgents"), { recursive: true });
    await writeFile(plist, "<plist/>");

    const result = await runInstaller(fx, ["--upgrade"]);

    expect(result.code, result.out).toBe(0);
    const lines = result.log.split("\n");
    const firstUnload = lines.indexOf(`launchctl unload -- ${plist}`);
    const firstLoad = lines.findIndex((l) => l.startsWith("launchctl load"));
    expect(firstUnload).toBeGreaterThanOrEqual(0);
    expect(firstUnload).toBeLessThan(firstLoad);
  });
});

describe("install.sh config and purge", () => {
  it("writes a commented .env template and comments out stock legacy defaults", async () => {
    const fresh = await createFixture("linux");
    expect((await runInstaller(fresh, [])).code).toBe(0);
    const template = await readFile(join(fresh.dataDir, ".env"), "utf8");
    expect(template.split("\n").filter((l) => l && !l.startsWith("#"))).toEqual([]);

    const legacy = await createFixture("linux");
    await mkdir(legacy.dataDir, { recursive: true });
    await writeFile(
      join(legacy.dataDir, ".env"),
      [
        "# littleimpd daemon configuration",
        "HOST=127.0.0.1",
        "CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173",
        "NODE_ENV=development",
        "ALLOWED_HOSTS=mine.local",
        "",
      ].join("\n")
    );
    expect((await runInstaller(legacy, [])).code).toBe(0);
    const migrated = (await readFile(join(legacy.dataDir, ".env"), "utf8")).split("\n");
    expect(migrated).toContain("#CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173");
    expect(migrated).toContain("#NODE_ENV=development");
    expect(migrated).toContain("ALLOWED_HOSTS=mine.local");
  });

  it("--uninstall --purge also removes the settings file with credentials", async () => {
    const fx = await createFixture("linux");
    const settingsDir = join(fx.home, ".config", "littleimp");
    await mkdir(settingsDir, { recursive: true });
    await writeFile(join(settingsDir, "config.json"), '{"ai":{"api_key":"sk-secret"}}');
    await mkdir(fx.dataDir, { recursive: true });

    const kept = await runInstaller(fx, ["--uninstall"]);
    expect(kept.code).toBe(0);
    expect(existsSync(join(settingsDir, "config.json"))).toBe(true);

    const purged = await runInstaller(fx, ["--uninstall", "--purge"]);
    expect(purged.code).toBe(0);
    expect(existsSync(join(settingsDir, "config.json"))).toBe(false);
    expect(existsSync(fx.dataDir)).toBe(false);
  });
});
