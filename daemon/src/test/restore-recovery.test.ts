import { describe, expect, it } from "bun:test";
import {
  localHealthUrl,
  restartCommandForPlatform,
  rollbackInstructions,
  stopCommandForPlatform,
} from "../restore-recovery.js";

describe("restore recovery helpers", () => {
  it("builds reachable local health URLs for wildcard and IPv6 hosts", () => {
    expect(localHealthUrl("0.0.0.0", 3210)).toBe("http://127.0.0.1:3210/health");
    expect(localHealthUrl("::", 3210)).toBe("http://127.0.0.1:3210/health");
    expect(localHealthUrl("::1", 3210)).toBe("http://[::1]:3210/health");
  });

  it("returns platform restart guidance without shelling out", () => {
    expect(restartCommandForPlatform("darwin")).toContain("launchctl");
    expect(restartCommandForPlatform("linux")).toContain("systemctl --user restart littleimpd");
    expect(restartCommandForPlatform("freebsd")).toContain("platform service manager");
  });

  it("returns Homebrew service commands for Homebrew installs on any platform", () => {
    const env = { LITTLEIMP_PACKAGE_MANAGER: "homebrew" };
    expect(restartCommandForPlatform("darwin", env)).toBe("brew services restart grimoire");
    expect(restartCommandForPlatform("linux", env)).toBe("brew services restart grimoire");
    expect(stopCommandForPlatform("darwin", env)).toBe("brew services stop grimoire");
    expect(restartCommandForPlatform("darwin", {})).toContain("launchctl");
  });

  it("names the stop command and media rollback in rollback instructions", () => {
    const instructions = rollbackInstructions("/tmp/rb", "/data/littleimp.db", "brew services restart grimoire", {
      stopCommand: "brew services stop grimoire",
      mediaCacheDir: "/data/media-cache",
    }).join("\n");
    expect(instructions).toContain("brew services stop grimoire");
    expect(instructions).toContain("/tmp/rb/media-cache");
    expect(instructions).toContain("/data/media-cache");
  });

  it("includes the exact rollback database path and restart command", () => {
    const instructions = rollbackInstructions(
      "/tmp/restore-rollbacks/pre-restore",
      "/Users/example/.local/share/littleimp/littleimp.db",
      "systemctl --user restart littleimpd"
    ).join("\n");

    expect(instructions).toContain("/tmp/restore-rollbacks/pre-restore/littleimp.db");
    expect(instructions).toContain("/Users/example/.local/share/littleimp/littleimp.db");
    expect(instructions).toContain("systemctl --user restart littleimpd");
  });
});
