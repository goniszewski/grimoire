import { homedir } from "os";
import { basename, join } from "path";

type PackageManagerEnv = Record<string, string | undefined>;

function isHomebrewInstall(env: PackageManagerEnv): boolean {
  return env.LITTLEIMP_PACKAGE_MANAGER === "homebrew";
}

const LAUNCHD_LABEL = "com.littleimp.daemon";

/** The installer's LaunchAgent plist path, shell-quoted when needed. */
function launchAgentPlist(env: PackageManagerEnv): string {
  const path = join(env.HOME || homedir(), "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
  return /^[A-Za-z0-9/._-]+$/.test(path) ? path : `'${path.replace(/'/g, "'\\''")}'`;
}

export function restartCommandForPlatform(
  platform: NodeJS.Platform = process.platform,
  env: PackageManagerEnv = process.env
): string {
  // Homebrew runs the daemon as the `homebrew.mxcl.grimoire` service on both
  // macOS and Linux, so the launchd/systemd labels below do not apply.
  if (isHomebrewInstall(env)) {
    return "brew services restart grimoire";
  }
  // The LaunchAgent sets KeepAlive, so `launchctl stop` is undone by launchd
  // immediately. Unload/load the plist instead; `;` lets the load run even
  // when the agent was already unloaded by the stop command.
  if (platform === "darwin") {
    const plist = launchAgentPlist(env);
    return `launchctl unload -w ${plist}; launchctl load -w ${plist}`;
  }
  if (platform === "linux") {
    return "systemctl --user restart littleimpd";
  }
  return "restart littleimpd with your platform service manager";
}

export function stopCommandForPlatform(
  platform: NodeJS.Platform = process.platform,
  env: PackageManagerEnv = process.env
): string | null {
  if (isHomebrewInstall(env)) return "brew services stop grimoire";
  if (platform === "darwin") return `launchctl unload -w ${launchAgentPlist(env)}`;
  if (platform === "linux") return "systemctl --user stop littleimpd";
  return null;
}

export function localHealthUrl(host: string, port: number): string {
  const trimmedHost = host.trim();
  const reachableHost = trimmedHost === "" || trimmedHost === "0.0.0.0" || trimmedHost === "::"
    ? "127.0.0.1"
    : trimmedHost;
  const urlHost = reachableHost.includes(":") && !reachableHost.startsWith("[")
    ? `[${reachableHost}]`
    : reachableHost;
  return `http://${urlHost}:${port}/health`;
}

export function rollbackInstructions(
  rollbackPath: string,
  dbPath: string,
  restartCommand: string,
  options: { stopCommand?: string | null; mediaCacheDir?: string } = {}
): string[] {
  const rollbackDbPath = join(rollbackPath, basename(dbPath));
  const stopCommand = options.stopCommand === undefined ? stopCommandForPlatform() : options.stopCommand;
  const lines = [
    stopCommand
      ? `If the restored library is not correct, stop littleimpd before rolling back (${stopCommand}).`
      : "If the restored library is not correct, stop littleimpd before rolling back.",
    `Copy ${rollbackDbPath} back to ${dbPath}.`,
  ];
  if (options.mediaCacheDir) {
    lines.push(
      `Copy the contents of ${join(rollbackPath, "media-cache")} (if present) back into ${options.mediaCacheDir}.`
    );
  }
  lines.push(`Restart littleimpd again with: ${restartCommand}.`);
  return lines;
}
