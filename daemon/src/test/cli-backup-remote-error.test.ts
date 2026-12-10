import { describe, it, expect } from "bun:test";
import { runLittleImpCli } from "../cli.js";

async function runCreate(response: Record<string, unknown>, args: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runLittleImpCli(["backup", "create", ...args], {
    env: {},
    fetch: (async () =>
      new Response(JSON.stringify(response), {
        status: 201,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout, stderr };
}

const LOCAL_RESULT = {
  path: "/tmp/littleimp/backups/2026-05-15T12-00-00-000Z",
  size_bytes: 4096,
  bookmark_count: 7,
  created_at: "2026-05-15T12:00:00.000Z",
};

describe("grimoire backup create with a failed S3 upload", () => {
  it("warns on stderr and exits non-zero", async () => {
    const { code, stdout, stderr } = await runCreate(
      { ...LOCAL_RESULT, remote_error: "Remote upload failed: AccessDenied" },
      []
    );
    expect(code).toBe(1);
    expect(stdout.join("\n")).toContain(`Backup created: ${LOCAL_RESULT.path}`);
    expect(stderr.join("\n")).toContain("S3 upload failed: Remote upload failed: AccessDenied");
  });

  it("prints the remote error as one line without control characters", async () => {
    const { stderr } = await runCreate(
      { ...LOCAL_RESULT, remote_error: "Denied\r\nFAKE: ok\u001b[2J\u0007" },
      []
    );
    expect(stderr).toEqual([
      "Warning: backup saved locally, but the S3 upload failed: Denied FAKE: ok[2J",
    ]);
  });

  it("keeps the JSON output parseable and still exits non-zero", async () => {
    const { code, stdout, stderr } = await runCreate(
      { ...LOCAL_RESULT, remote_error: "Remote upload failed: timeout" },
      ["--json"]
    );
    expect(code).toBe(1);
    expect(JSON.parse(stdout.join("\n")).remote_error).toBe("Remote upload failed: timeout");
    expect(stderr.length).toBe(1);
  });

  it("exits zero when there is no remote error", async () => {
    const { code, stderr } = await runCreate(LOCAL_RESULT, []);
    expect(code).toBe(0);
    expect(stderr).toEqual([]);
  });
});
