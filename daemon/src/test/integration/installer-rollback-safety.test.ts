/**
 * install.sh must not silently delete a rollback copy left by an earlier failed
 * upgrade, must restart the previous service whenever it stopped it (even when
 * the very first `mv` of the swap fails), and --purge must remove quarantined
 * and half-written settings files that carry the same credentials.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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

type Fixture = { repo: string; home: string; bin: string; log: string; installDir: string; dataDir: string };

async function createFixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "grimoire-installer-rollback-"));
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
    `#!/usr/bin/env bash\ncase "\${1:-}" in\n  --version) printf '1.2.3\\n' ;;\n  *) exit 0 ;;\nesac\n`
  );
  await writeExecutable(join(bin, "curl"), `#!/usr/bin/env bash\nprintf '{"status":"ok"}\\n'\n`);
  await writeExecutable(join(bin, "uname"), `#!/usr/bin/env bash\nprintf 'Linux\\n'\n`);
  await writeExecutable(
    join(bin, "systemctl"),
    `#!/usr/bin/env bash
printf 'systemctl %s\\n' "$*" >> "${log}"
if [[ " $* " == *" is-active "* ]]; then exit 3; fi
exit 0
`
  );
  // Fails the first step of the swap (current install -> .daemon.previous).
  await writeExecutable(
    join(bin, "mv"),
    `#!/usr/bin/env bash
if [[ -n "\${FAKE_MV_FAIL_BACKUP:-}" && "\${!#}" == *"/.daemon.previous" ]]; then
  printf 'mv: injected failure\\n' >&2
  exit 1
fi
exec /bin/mv "$@"
`
  );

  const dataDir = join(home, ".local", "share", "littleimp");
  return { repo, home, bin, log, installDir: join(dataDir, "daemon"), dataDir };
}

async function seedPreviousInstall(fx: Fixture): Promise<void> {
  await mkdir(join(fx.installDir, "src"), { recursive: true });
  await writeFile(join(fx.installDir, "src", "index.ts"), "// old version\n");
  await mkdir(join(fx.dataDir, "dist"), { recursive: true });
  await writeFile(join(fx.dataDir, "dist", "index.html"), "<title>old</title>");
  // A unit file makes restart_previous_service act on Linux.
  await mkdir(join(fx.home, ".config", "systemd", "user"), { recursive: true });
  await writeFile(join(fx.home, ".config", "systemd", "user", "littleimpd.service"), "[Unit]\n");
}

async function runInstaller(
  fx: Fixture,
  args: string[],
  extraEnv: Record<string, string> = {}
): Promise<{ code: number; out: string; log: string }> {
  const proc = Bun.spawn({
    cmd: ["bash", join(fx.repo, "daemon", "install.sh"), ...args],
    cwd: join(fx.repo, "daemon"),
    env: {
      ...process.env,
      HOME: fx.home,
      XDG_CONFIG_HOME: join(fx.home, ".config"),
      PATH: `${fx.bin}:${process.env.PATH ?? ""}`,
      ...extraEnv,
    },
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

describe("install.sh rollback copies", () => {
  it("refuses to delete a .daemon.previous left by an earlier failed upgrade", async () => {
    const fx = await createFixture();
    await seedPreviousInstall(fx);
    const stale = join(fx.dataDir, ".daemon.previous");
    await mkdir(join(stale, "src"), { recursive: true });
    await writeFile(join(stale, "src", "index.ts"), "// last working version\n");

    const result = await runInstaller(fx, ["--upgrade"]);

    expect(result.code).not.toBe(0);
    expect(result.out).toContain(stale);
    expect(result.out).toContain("--force");
    expect(await readFile(join(stale, "src", "index.ts"), "utf8")).toBe("// last working version\n");
    expect(await readFile(join(fx.installDir, "src", "index.ts"), "utf8")).toBe("// old version\n");
    expect(result.log).not.toContain("systemctl --user stop");
  });

  it("deletes stale rollback copies with --force and says so", async () => {
    const fx = await createFixture();
    await seedPreviousInstall(fx);
    await mkdir(join(fx.dataDir, ".dist.previous"), { recursive: true });

    const result = await runInstaller(fx, ["--upgrade", "--force"]);

    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain("deleting rollback copy");
    expect(existsSync(join(fx.dataDir, ".dist.previous"))).toBe(false);
    expect(await readFile(join(fx.installDir, "src", "index.ts"), "utf8")).toBe("// new version\n");
  });

  it("restarts the previous service when the first move of the swap fails", async () => {
    const fx = await createFixture();
    await seedPreviousInstall(fx);

    const result = await runInstaller(fx, ["--upgrade"], { FAKE_MV_FAIL_BACKUP: "1" });

    expect(result.code).not.toBe(0);
    expect(await readFile(join(fx.installDir, "src", "index.ts"), "utf8")).toBe("// old version\n");
    expect(result.log).toContain("systemctl --user restart littleimpd");
  });
});

describe("install.sh --purge settings leftovers", () => {
  it("removes config.json.corrupt-* and config.json.tmp-* next to config.json", async () => {
    const fx = await createFixture();
    const settingsDir = join(fx.home, ".config", "littleimp");
    await mkdir(settingsDir, { recursive: true });
    await writeFile(join(settingsDir, "config.json"), '{"ai":{"api_key":"sk-secret"}}');
    await writeFile(join(settingsDir, "config.json.corrupt-2026-01-01T00-00-00-000Z"), '{"ai":{"api_key":"sk-old"');
    await writeFile(join(settingsDir, "config.json.tmp-123-1700000000000"), '{"ai":{"api_key":"sk-half"}}');
    await writeFile(join(settingsDir, "unrelated.txt"), "keep");
    await mkdir(fx.dataDir, { recursive: true });

    const purged = await runInstaller(fx, ["--uninstall", "--purge"]);

    expect(purged.code, purged.out).toBe(0);
    expect(await readdir(settingsDir)).toEqual(["unrelated.txt"]);
  });

  it("removes leftovers even when config.json itself is already gone", async () => {
    const fx = await createFixture();
    const settingsDir = join(fx.home, ".config", "littleimp");
    await mkdir(settingsDir, { recursive: true });
    await writeFile(join(settingsDir, "config.json.corrupt-2026-01-01T00-00-00-000Z"), "{");

    const purged = await runInstaller(fx, ["--uninstall", "--purge"]);

    expect(purged.code, purged.out).toBe(0);
    expect(existsSync(settingsDir)).toBe(false);
  });
});
