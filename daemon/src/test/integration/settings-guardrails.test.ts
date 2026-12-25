import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { makeTestDb } from "../helpers/db.js";

let createApp: typeof import("../../server.js").createApp;
let JobQueue: typeof import("../../queue.js").JobQueue;
let settingsManager: typeof import("../../settings.js").settingsManager;

describe("settings guardrails", () => {
  const originalXdgConfigHome = process.env.XDG_CONFIG_HOME;
  const configHome = mkdtempSync(join(tmpdir(), "littleimp-settings-guardrails-"));
  let db: Database;
  let originalFetch: typeof globalThis.fetch;

  beforeAll(async () => {
    process.env.XDG_CONFIG_HOME = configHome;
    ({ createApp } = await import("../../server.js"));
    ({ JobQueue } = await import("../../queue.js"));
    ({ settingsManager } = await import("../../settings.js"));
  });

  beforeEach(() => {
    rmSync(join(configHome, "littleimp"), { recursive: true, force: true });
    settingsManager.invalidate();
    db = makeTestDb();
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "pong" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    settingsManager.invalidate();
    db.close();
  });

  afterAll(() => {
    if (originalXdgConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = originalXdgConfigHome;
    rmSync(configHome, { recursive: true, force: true });
  });

  function makeApp() {
    return createApp({ db, queue: new JobQueue(), startTime: new Date(), version: "0.0.0-test" });
  }

  async function putSettings(app: ReturnType<typeof makeApp>, patch: unknown): Promise<Response> {
    return app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
  }

  it("test-ai accepts every contract provider, not just the six hardcoded ones", async () => {
    const app = makeApp();
    await putSettings(app, {
      ai: {
        provider: "litellm",
        litellm: { api_key: "k", base_url: "http://litellm.example:4000", model: "gpt-4o-mini" },
      },
    });
    for (const provider of ["litellm", "requesty", "trustedrouter", "cheaperinference"] as const) {
      const res = await app.request(`/settings/test-ai?provider=${provider}`, { method: "POST" });
      const body = (await res.json()) as { ok: boolean; error?: string };
      // Configured providers are tested (mocked fetch succeeds); the point is
      // they are not rejected as "Unknown provider".
      expect(res.status).toBe(200);
      expect(body.error ?? "").not.toContain("Unknown provider");
    }
    const bogus = await app.request("/settings/test-ai?provider=bogus", { method: "POST" });
    const bogusBody = (await bogus.json()) as { ok: boolean; error?: string };
    expect(bogusBody.ok).toBe(false);
    expect(bogusBody.error).toContain("Unknown provider");
  });

  it("rejects base_url values with embedded credentials", async () => {
    const app = makeApp();
    const res = await putSettings(app, {
      ai: { openai_compatible: { api_key: "k", base_url: "https://user:pass@proxy.example/v1", model: "m" } },
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { detail?: string };
    expect(body.detail).toContain("embedded credentials");

    const embRes = await putSettings(app, {
      ai: { embeddings: { ollama: { base_url: "http://user:pass@host:11434" } } },
    });
    expect(embRes.status).toBe(422);
  });

  it("redacts credentials from base_url in GET /settings runtime payload", async () => {
    const app = makeApp();
    // Write a credentialed URL directly through the manager (validation guards
    // the API path; the read path must still never leak userinfo).
    settingsManager.write({
      ai: { ollama: { base_url: "http://user:pass@ollama.example:11434", model: "llama3" } },
    } as never);
    settingsManager.invalidate();

    const res = await app.request("/settings");
    const body = (await res.json()) as {
      data: { ai: { ollama: { base_url: string } }; runtime: { llm: { base_url: string | null } } };
    };
    expect(body.data.ai.ollama.base_url).not.toContain("user:pass");
    expect(body.data.runtime.llm.base_url ?? "").not.toContain("user:pass");
    expect(JSON.stringify(body)).not.toContain("pass@");
  });

  it("keeps query strings on saved base_url so a PATCH round trip does not rewrite them", async () => {
    const app = makeApp();
    const url = "https://proxy.example/v1?api-version=2024-02-01";
    await putSettings(app, { ai: { openai_compatible: { api_key: "k", base_url: url, model: "m" } } });

    const res = await app.request("/settings");
    const body = (await res.json()) as { data: { ai: { openai_compatible: { base_url: string } } } };
    expect(body.data.ai.openai_compatible.base_url).toBe(url);
  });

  it("rejects ai.fallbacks that contain the primary provider", async () => {
    const app = makeApp();
    await putSettings(app, { ai: { provider: "openai" } });
    const res = await putSettings(app, { ai: { fallbacks: ["ollama", "openai"] } });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { detail?: string };
    expect(body.detail).toContain("primary");
  });
});
