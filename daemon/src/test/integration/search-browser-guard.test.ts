import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { JobQueue } from "../../queue.js";
import { makeTestDb } from "../helpers/db.js";

let createApp: typeof import("../../server.js").createApp;
let settingsManager: typeof import("../../settings.js").settingsManager;

/** Semantic and hybrid search call the embedding provider, so web pages must not trigger them. */
describe("GET /search from a browser", () => {
  const originalXdgConfigHome = process.env.XDG_CONFIG_HOME;
  const configHome = mkdtempSync(join(tmpdir(), "littleimp-search-guard-"));
  const originalFetch = globalThis.fetch;
  let db: Database;
  let providerCalls: number;

  beforeAll(async () => {
    process.env.XDG_CONFIG_HOME = configHome;
    ({ createApp } = await import("../../server.js"));
    ({ settingsManager } = await import("../../settings.js"));
  });

  beforeEach(async () => {
    rmSync(join(configHome, "littleimp"), { recursive: true, force: true });
    settingsManager.invalidate();
    db = makeTestDb();
    const saved = await makeApp().request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ai: { embeddings: { provider: "ollama", model: "test-embed" } } }),
    });
    expect(saved.status).toBe(200);
    providerCalls = 0;
    globalThis.fetch = (async () => {
      providerCalls += 1;
      return new Response(JSON.stringify({ data: [{ embedding: [0, 0] }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    settingsManager.invalidate();
    db.close();
  });

  afterAll(() => {
    if (originalXdgConfigHome === undefined) {
      delete process.env.XDG_CONFIG_HOME;
    } else {
      process.env.XDG_CONFIG_HOME = originalXdgConfigHome;
    }
    rmSync(configHome, { recursive: true, force: true });
  });

  function makeApp() {
    return createApp({ db, queue: new JobQueue(), startTime: new Date(), version: "0.0.0-test" });
  }

  function search(mode: string, headers: Record<string, string> = {}) {
    return makeApp().request(`/search?q=marker&mode=${mode}`, { headers });
  }

  for (const mode of ["semantic", "hybrid"]) {
    const untrusted: Array<[string, Record<string, string>]> = [
      ["a cross-site navigation or image", { "Sec-Fetch-Site": "cross-site" }],
      ["a page on another local port", { "Sec-Fetch-Site": "same-site" }],
      ["a request that only carries Origin", { Origin: "http://other.example" }],
    ];
    for (const [name, headers] of untrusted) {
      it(`refuses ${mode} search for ${name} without calling the provider`, async () => {
        const res = await search(mode, headers);
        expect(res.status).toBe(403);
        expect(providerCalls).toBe(0);
      });
    }

    it(`runs ${mode} search for the app, which sends its header`, async () => {
      const res = await search(mode, { "Sec-Fetch-Site": "same-origin", "X-LittleImp-Frontend": "1" });
      expect(res.status).toBe(200);
      expect(providerCalls).toBe(1);
    });

    it(`runs ${mode} search for scripts, which send no browser headers`, async () => {
      const res = await search(mode);
      expect(res.status).toBe(200);
      expect(providerCalls).toBe(1);
    });
  }

  it("leaves keyword search open, as it calls no provider", async () => {
    const res = await search("keyword", { "Sec-Fetch-Site": "cross-site" });
    expect(res.status).toBe(200);
    expect(providerCalls).toBe(0);
  });
});
