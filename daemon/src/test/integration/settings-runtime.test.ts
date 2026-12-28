import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { BookmarkRepository } from "../../db/bookmark-repository.js";
import { EmbeddingRepository } from "../../db/embedding-repository.js";
import { API_KEY_PROVIDER_IDS, defaultApiKeyProviderSettings } from "../../../../shared/ai-provider-defaults.js";
import { makeTestDb } from "../helpers/db.js";

let createApp: typeof import("../../server.js").createApp;
let JobQueue: typeof import("../../queue.js").JobQueue;
let runPipeline: typeof import("../../pipeline/pipeline.js").runPipeline;
let settingsManager: typeof import("../../settings.js").settingsManager;
let resolveRuntimeSettings: typeof import("../../runtime-settings.js").resolveRuntimeSettings;
let Config: typeof import("../../config.js").Config;

type MutableConfig = {
  LLM_API_KEY: string;
  EMBEDDING_API_KEY: string;
};

function withUrl(res: Response, url: string): Response {
  return new Proxy(res, {
    get(target, prop) {
      if (prop === "url") return url;
      const val = (target as unknown as Record<string | symbol, unknown>)[prop];
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
}

function makeHtmlResponse(html: string, finalUrl: string): Response {
  const bytes = new TextEncoder().encode(html);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const res = new Response(stream, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
  return withUrl(res, finalUrl);
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function requestHeaders(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1]
): Headers {
  if (init?.headers) return new Headers(init.headers);
  if (input instanceof Request) return input.headers;
  return new Headers();
}

function requestJsonBody(init?: Parameters<typeof fetch>[1]): Record<string, unknown> {
  if (typeof init?.body !== "string") return {};
  return JSON.parse(init.body) as Record<string, unknown>;
}

describe("settings-driven AI runtime configuration", () => {
  const originalXdgConfigHome = process.env.XDG_CONFIG_HOME;
  const originalLlmApiKey = process.env.LLM_API_KEY;
  const configHome = mkdtempSync(join(tmpdir(), "littleimp-settings-runtime-"));
  let db: Database;
  let originalFetch: typeof globalThis.fetch;
  let originalConfigLlmApiKey = "";
  let originalConfigEmbeddingApiKey = "";

  beforeAll(async () => {
    process.env.XDG_CONFIG_HOME = configHome;
    process.env.LLM_API_KEY = "env-fallback-key";
    ({ Config } = await import("../../config.js"));
    originalConfigLlmApiKey = Config.LLM_API_KEY;
    originalConfigEmbeddingApiKey = Config.EMBEDDING_API_KEY;
    (Config as MutableConfig).LLM_API_KEY = "env-fallback-key";
    (Config as MutableConfig).EMBEDDING_API_KEY = "env-fallback-key";
    ({ createApp } = await import("../../server.js"));
    ({ JobQueue } = await import("../../queue.js"));
    ({ runPipeline } = await import("../../pipeline/pipeline.js"));
    ({ settingsManager } = await import("../../settings.js"));
    ({ resolveRuntimeSettings } = await import("../../runtime-settings.js"));
  });

  beforeEach(() => {
    rmSync(join(configHome, "littleimp"), { recursive: true, force: true });
    settingsManager.invalidate();
    db = makeTestDb();
    originalFetch = globalThis.fetch;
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
    if (originalLlmApiKey === undefined) {
      delete process.env.LLM_API_KEY;
    } else {
      process.env.LLM_API_KEY = originalLlmApiKey;
    }
    (Config as MutableConfig).LLM_API_KEY = originalConfigLlmApiKey;
    (Config as MutableConfig).EMBEDDING_API_KEY = originalConfigEmbeddingApiKey;
    rmSync(configHome, { recursive: true, force: true });
  });

  it("uses OpenAI settings saved through PUT /settings for pipeline enrichment and embeddings", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });

    const settingsRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "openai",
          openai: { api_key: "settings-openai-key", model: "gpt-settings" },
          embeddings: { provider: "openai", model: "embed-settings" },
        },
      }),
    });
    expect(settingsRes.status).toBe(200);

    const bookmarkId = crypto.randomUUID();
    const url = "https://example.com/settings-runtime";
    db.run(
      `INSERT INTO bookmarks (id, url, domain, title, status)
       VALUES (?, ?, ?, ?, 'saved')`,
      [bookmarkId, url, "example.com", "Settings Runtime"]
    );

    const outbound: Array<{ url: string; authorization: string | null }> = [];
    globalThis.fetch = (async (input, init) => {
      const urlString = requestUrl(input);
      const headers = requestHeaders(input, init);
      outbound.push({ url: urlString, authorization: headers.get("authorization") });

      if (urlString === url) {
        return makeHtmlResponse(
          `<html><head><title>Settings Runtime</title></head>
           <body><article><p>Runtime settings should drive enrichment.</p></article></body></html>`,
          url
        );
      }

      if (urlString.endsWith("/chat/completions")) {
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "Summary from settings-driven LLM.",
                  tags: ["runtime-settings"],
                  category: "Article",
                  confidence: 0.95,
                }),
              },
            },
          ],
        });
      }

      if (urlString.endsWith("/embeddings")) {
        return jsonResponse({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
      }

      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    await runPipeline(db, { bookmarkId, url });

    const content = db
      .query<{ summary: string | null }, [string]>(
        "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
      )
      .get(bookmarkId);
    expect(content?.summary).toBe("Summary from settings-driven LLM.");

    const embedding = new EmbeddingRepository(db).getByBookmarkId(bookmarkId);
    expect(embedding?.model).toBe("embed-settings");
    expect(embedding?.vector[0]).toBeCloseTo(0.1, 5);
    expect(embedding?.vector[1]).toBeCloseTo(0.2, 5);
    expect(embedding?.vector[2]).toBeCloseTo(0.3, 5);

    expect(
      outbound.some(
        (req) =>
          req.url.endsWith("/chat/completions") &&
          req.authorization === "Bearer settings-openai-key"
      )
    ).toBe(true);
    expect(
      outbound.some(
        (req) =>
          req.url.endsWith("/embeddings") &&
          req.authorization === "Bearer settings-openai-key"
      )
    ).toBe(true);
  });

  it("uses embedding settings saved through PUT /settings for semantic search and related bookmarks", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });
    const bookmarkRepo = new BookmarkRepository(db);
    const embeddingRepo = new EmbeddingRepository(db);
    const source = bookmarkRepo.create("https://example.com/source", "Source");
    const related = bookmarkRepo.create("https://example.com/related", "Related");
    embeddingRepo.upsert(source.id, "embed-settings", [1, 0]);
    embeddingRepo.upsert(related.id, "embed-settings", [0.9, 0.1]);

    const settingsRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "none",
          openai: { api_key: "settings-embedding-key", model: "gpt-settings" },
          embeddings: { provider: "openai", model: "embed-settings" },
        },
      }),
    });
    expect(settingsRes.status).toBe(200);

    const outbound: Array<{ url: string; authorization: string | null }> = [];
    globalThis.fetch = (async (input, init) => {
      const urlString = requestUrl(input);
      const headers = requestHeaders(input, init);
      outbound.push({ url: urlString, authorization: headers.get("authorization") });
      if (urlString.endsWith("/embeddings")) {
        return jsonResponse({ data: [{ embedding: [1, 0] }] });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const searchRes = await app.request("/search?q=source&mode=semantic");
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as { data: Array<{ id: string }> };
    expect(searchJson.data.map((item) => item.id)).toContain(source.id);

    const hybridRes = await app.request("/search?q=source&mode=hybrid");
    expect(hybridRes.status).toBe(200);
    const hybridJson = (await hybridRes.json()) as { data: Array<{ id: string }> };
    expect(hybridJson.data.map((item) => item.id)).toContain(source.id);

    const relatedRes = await app.request(`/bookmarks/${source.id}/related`);
    expect(relatedRes.status).toBe(200);
    const relatedJson = (await relatedRes.json()) as { data: Array<{ id: string }> };
    expect(relatedJson.data.map((item) => item.id)).toContain(related.id);

    expect(
      outbound.some(
        (req) =>
          req.url.endsWith("/embeddings") &&
          req.authorization === "Bearer settings-embedding-key"
      )
    ).toBe(true);
  });

  it("does not return related bookmarks when the source embedding uses a different model", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });
    const bookmarkRepo = new BookmarkRepository(db);
    const embeddingRepo = new EmbeddingRepository(db);
    const source = bookmarkRepo.create("https://example.com/old-source", "Old Source");
    const candidate = bookmarkRepo.create("https://example.com/current-candidate", "Current Candidate");
    embeddingRepo.upsert(source.id, "old-embedding-model", [1, 0]);
    embeddingRepo.upsert(candidate.id, "embed-settings", [1, 0]);

    const settingsRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "none",
          openai: { api_key: "settings-embedding-key", model: "gpt-settings" },
          embeddings: { provider: "openai", model: "embed-settings" },
        },
      }),
    });
    expect(settingsRes.status).toBe(200);

    const relatedRes = await app.request(`/bookmarks/${source.id}/related`);
    expect(relatedRes.status).toBe(200);
    const relatedJson = (await relatedRes.json()) as { data: Array<{ id: string }> };
    expect(relatedJson.data).toEqual([]);
  });

  it("does not persist environment fallback secrets during unrelated settings updates", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });

    const putRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ai: { provider: "openai" }, app: { theme: "dark" } }),
    });
    expect(putRes.status).toBe(200);

    const stored = readFileSync(join(configHome, "littleimp", "config.json"), "utf-8");
    expect(stored).not.toContain("env-fallback-key");
    expect(settingsManager.read().ai.openai.api_key).toBe("");

    const requests: Array<{ url: string; authorization: string | null }> = [];
    globalThis.fetch = (async (input, init) => {
      const urlString = requestUrl(input);
      const headers = requestHeaders(input, init);
      requests.push({ url: urlString, authorization: headers.get("authorization") });
      return jsonResponse({ choices: [{ message: { content: "pong" } }] });
    }) as typeof fetch;

    const testRes = await app.request("/settings/test-ai", { method: "POST" });
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as { ok: boolean };
    expect(testJson.ok).toBe(true);
    expect(requests).toEqual([
      {
        url: "https://api.openai.com/v1/chat/completions",
        authorization: "Bearer env-fallback-key",
      },
    ]);
  });

  it("reports runtime capability without secrets and ignores redacted secret placeholders on save", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });

    const putRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "openai",
          openai: { api_key: "persisted-secret-key", model: "gpt-settings" },
          embeddings: { provider: "openai", model: "embed-settings" },
        },
      }),
    });
    expect(putRes.status).toBe(200);

    const getRes = await app.request("/settings");
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      data: {
        ai: { openai: { api_key: string } };
        runtime: {
          llm: { enabled: boolean; provider: string; model: string | null; base_url: string | null };
          embeddings: { enabled: boolean; provider: string; model: string | null; base_url: string | null };
        };
      };
    };

    expect(getJson.data.ai.openai.api_key).toBe("***");
    expect(getJson.data.runtime.llm).toEqual({
      enabled: true,
      provider: "openai",
      model: "gpt-settings",
      base_url: "https://api.openai.com/v1",
    });
    expect(getJson.data.runtime.embeddings).toEqual({
      enabled: true,
      provider: "openai",
      model: "embed-settings",
      base_url: "https://api.openai.com/v1",
    });
    expect(JSON.stringify(getJson.data.runtime)).not.toContain("persisted-secret-key");

    const roundTripRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(getJson.data),
    });
    expect(roundTripRes.status).toBe(200);

    expect(settingsManager.read().ai.openai.api_key).toBe("persisted-secret-key");
  });

  it("lets embeddings use a local Ollama URL while the LLM is a remote provider", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });

    const putRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "anthropic",
          anthropic: {
            api_key: "anthropic-secret",
            base_url: "https://api.anthropic.com",
            model: "claude-sonnet-4-6",
          },
          ollama: { base_url: "http://llm-host:11434", model: "llama3" },
          embeddings: {
            provider: "ollama",
            model: "nomic-embed-text",
            ollama: { base_url: "http://embed-host:11434" },
          },
        },
      }),
    });
    expect(putRes.status).toBe(200);

    const getJson = (await (await app.request("/settings")).json()) as {
      data: { runtime: { embeddings: { enabled: boolean; base_url: string | null } } };
    };
    expect(getJson.data.runtime.embeddings.enabled).toBe(true);
    expect(getJson.data.runtime.embeddings.base_url).toBe("http://embed-host:11434/v1");

    // Clearing the embedding URL falls back to the Ollama LLM URL.
    const clearRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ai: { embeddings: { ollama: { base_url: "" } } } }),
    });
    expect(clearRes.status).toBe(200);
    const fallbackJson = (await (await app.request("/settings")).json()) as {
      data: { runtime: { embeddings: { base_url: string | null } } };
    };
    expect(fallbackJson.data.runtime.embeddings.base_url).toBe("http://llm-host:11434/v1");
  });

  it("rejects an invalid embedding Ollama URL", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });
    const res = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ai: { embeddings: { ollama: { base_url: "ftp://nope" } } } }),
    });
    expect(res.status).toBe(422);
  });

  it("stores a dedicated OpenAI embedding key, redacts it, and preserves it on round-trip", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });
    const putRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "anthropic",
          embeddings: { provider: "openai", model: "text-embedding-3-small", openai: { api_key: "embed-only-key" } },
        },
      }),
    });
    expect(putRes.status).toBe(200);

    const getJson = (await (await app.request("/settings")).json()) as {
      data: { ai: { embeddings: { openai: { api_key: string } } }; runtime: { embeddings: { enabled: boolean } } };
    };
    expect(getJson.data.ai.embeddings.openai.api_key).toBe("***");
    expect(getJson.data.runtime.embeddings.enabled).toBe(true);
    expect(JSON.stringify(getJson)).not.toContain("embed-only-key");

    const roundTrip = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(getJson.data),
    });
    expect(roundTrip.status).toBe(200);
    expect(settingsManager.read().ai.embeddings.openai.api_key).toBe("embed-only-key");
  });

  it("persists fallback providers, reports them in runtime, and rejects invalid lists", async () => {
    const app = createApp({ db, queue: new JobQueue(), startTime: new Date(), version: "0.0.0-test" });
    const put = (ai: unknown) =>
      app.request("/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ai }),
      });

    expect((await put({ fallbacks: ["none"] })).status).toBe(422);
    expect((await put({ fallbacks: ["ollama", "ollama"] })).status).toBe(422);
    expect((await put({ fallbacks: "ollama" })).status).toBe(422);

    const ok = await put({
      provider: "anthropic",
      anthropic: { api_key: "a-key", base_url: "https://api.anthropic.com", model: "claude-sonnet-4-6" },
      fallbacks: ["ollama"],
      ollama: { base_url: "http://localhost:11434", model: "llama3" },
    });
    expect(ok.status).toBe(200);

    const json = (await (await app.request("/settings")).json()) as {
      data: {
        ai: { fallbacks: string[] };
        runtime: {
          llm_fallbacks: Array<{ provider: string; enabled: boolean; model: string | null; base_url: string | null }>;
        };
      };
    };
    expect(json.data.ai.fallbacks).toEqual(["ollama"]);
    expect(json.data.runtime.llm_fallbacks).toEqual([
      { enabled: true, provider: "ollama", model: "llama3", base_url: "http://localhost:11434/v1" },
    ]);
  });

  it("tests a specific fallback provider and the embedding provider", async () => {
    const app = createApp({ db, queue: new JobQueue(), startTime: new Date(), version: "0.0.0-test" });
    await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "anthropic",
          fallbacks: ["ollama"],
          ollama: { base_url: "http://fallback-host:11434", model: "llama3" },
          embeddings: { provider: "ollama", model: "nomic-embed-text", ollama: { base_url: "http://embed-host:11434" } },
        },
      }),
    });

    const urls: string[] = [];
    globalThis.fetch = (async (input) => {
      const url = requestUrl(input);
      urls.push(url);
      if (url.endsWith("/embeddings")) return jsonResponse({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
      return jsonResponse({ choices: [{ message: { content: "pong" } }] });
    }) as typeof fetch;

    const llm = (await (await app.request("/settings/test-ai?provider=ollama", { method: "POST" })).json()) as { ok: boolean };
    expect(llm.ok).toBe(true);
    expect(urls[0]).toContain("fallback-host:11434");

    const bad = (await (await app.request("/settings/test-ai?provider=bogus", { method: "POST" })).json()) as { ok: boolean };
    expect(bad.ok).toBe(false);

    const emb = (await (await app.request("/settings/test-embeddings", { method: "POST" })).json()) as {
      ok: boolean;
      message?: string;
    };
    expect(emb.ok).toBe(true);
    expect(emb.message).toContain("3-dimension");
    expect(urls[urls.length - 1]).toContain("embed-host:11434");
  });

  it("normalizes Ollama settings to OpenAI-compatible local runtime endpoints", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });

    const putRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "ollama",
          ollama: { base_url: "http://localhost:11434", model: "llama3" },
          embeddings: { provider: "ollama", model: "nomic-embed-text" },
        },
      }),
    });
    expect(putRes.status).toBe(200);

    const getRes = await app.request("/settings");
    const getJson = (await getRes.json()) as {
      data: {
        runtime: {
          llm: { enabled: boolean; provider: string; model: string | null; base_url: string | null };
          embeddings: { enabled: boolean; provider: string; model: string | null; base_url: string | null };
        };
      };
    };
    expect(getJson.data.runtime.llm).toEqual({
      enabled: true,
      provider: "ollama",
      model: "llama3",
      base_url: "http://localhost:11434/v1",
    });
    expect(getJson.data.runtime.embeddings).toEqual({
      enabled: true,
      provider: "ollama",
      model: "nomic-embed-text",
      base_url: "http://localhost:11434/v1",
    });

    const requests: Array<{ url: string; authorization: string | null }> = [];
    globalThis.fetch = (async (input, init) => {
      const urlString = requestUrl(input);
      const headers = requestHeaders(input, init);
      requests.push({ url: urlString, authorization: headers.get("authorization") });
      return jsonResponse({ choices: [{ message: { content: "pong" } }] });
    }) as typeof fetch;

    const testRes = await app.request("/settings/test-ai", { method: "POST" });
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as { ok: boolean };
    expect(testJson.ok).toBe(true);
    expect(requests).toEqual([
      {
        url: "http://localhost:11434/v1/chat/completions",
        authorization: null,
      },
    ]);
  });

  it("redacts, preserves, and resolves new provider secrets without leaking runtime data", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });

    const putRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "anthropic",
          anthropic: {
            api_key: "anthropic-secret",
            base_url: "https://api.anthropic.com",
            model: "claude-sonnet-4-6",
          },
          openrouter: {
            api_key: "openrouter-secret",
            base_url: "https://openrouter.ai/api/v1",
            model: "openai/gpt-latest",
          },
          openai_compatible: {
            api_key: "custom-secret",
            base_url: "https://llm.example.test/v1",
            model: "custom-chat",
          },
          deepseek: {
            api_key: "deepseek-secret",
            base_url: "https://api.deepseek.com",
            model: "deepseek-v4-flash",
          },
          bf16: {
            api_key: "bf16-secret",
            base_url: "https://api.bf16.ai/v1",
            model: "deepseek/deepseek-v4.1-flash-uncensored",
          },
          litellm: {
            api_key: "sk-litellm-secret",
            base_url: "http://localhost:4000",
            model: "claude-sonnet",
          },
          embeddings: {
            provider: "openai_compatible",
            model: "text-embedding-3-small",
            openai_compatible: {
              api_key: "embedding-secret",
              base_url: "https://embed.example.test/v1",
              model: "custom-embed",
            },
          },
        },
      }),
    });
    expect(putRes.status).toBe(200);

    const getRes = await app.request("/settings");
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      data: {
        ai: {
          anthropic: { api_key: string };
          openrouter: { api_key: string };
          openai_compatible: { api_key: string };
          deepseek: { api_key: string };
          bf16: { api_key: string };
          litellm: { api_key: string };
          embeddings: { openai_compatible: { api_key: string } };
        };
        runtime: {
          llm: { enabled: boolean; provider: string; model: string | null; base_url: string | null };
          embeddings: { enabled: boolean; provider: string; model: string | null; base_url: string | null };
        };
      };
    };

    expect(getJson.data.ai.anthropic.api_key).toBe("***");
    expect(getJson.data.ai.openrouter.api_key).toBe("***");
    expect(getJson.data.ai.openai_compatible.api_key).toBe("***");
    expect(getJson.data.ai.deepseek.api_key).toBe("***");
    expect(getJson.data.ai.bf16.api_key).toBe("***");
    expect(getJson.data.ai.litellm.api_key).toBe("***");
    expect(getJson.data.ai.embeddings.openai_compatible.api_key).toBe("***");
    expect(getJson.data.runtime.llm).toEqual({
      enabled: true,
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      base_url: "https://api.anthropic.com/v1",
    });
    expect(getJson.data.runtime.embeddings).toEqual({
      enabled: true,
      provider: "openai_compatible",
      model: "custom-embed",
      base_url: "https://embed.example.test/v1",
    });
    expect(JSON.stringify(getJson.data.runtime)).not.toContain("anthropic-secret");
    expect(JSON.stringify(getJson.data.runtime)).not.toContain("embedding-secret");

    const roundTripRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(getJson.data),
    });
    expect(roundTripRes.status).toBe(200);

    const stored = settingsManager.read();
    expect(stored.ai.anthropic.api_key).toBe("anthropic-secret");
    expect(stored.ai.openrouter.api_key).toBe("openrouter-secret");
    expect(stored.ai.openai_compatible.api_key).toBe("custom-secret");
    expect(stored.ai.deepseek.api_key).toBe("deepseek-secret");
    expect(stored.ai.bf16.api_key).toBe("bf16-secret");
    expect(stored.ai.embeddings.openai_compatible.api_key).toBe("embedding-secret");
  });

  it("redacts API keys for every provider in API_KEY_PROVIDER_IDS", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });

    // Build a settings payload with a unique secret for every API-key provider.
    const aiPayload: Record<string, unknown> = {
      provider: "none",
      ...defaultApiKeyProviderSettings(),
    };
    for (const id of API_KEY_PROVIDER_IDS) {
      (aiPayload[id] as Record<string, unknown>).api_key = `secret-${id}`;
    }

    const putRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ai: aiPayload }),
    });
    expect(putRes.status).toBe(200);

    const getRes = await app.request("/settings");
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { data: { ai: Record<string, { api_key: string }> } };

    // Every provider in the loop must have its key redacted — no silent gaps.
    for (const id of API_KEY_PROVIDER_IDS) {
      expect(getJson.data.ai[id]?.api_key, `api_key for provider "${id}" should be redacted`).toBe("***");
    }

    // And the stored (unredacted) values must round-trip correctly.
    const stored = settingsManager.read();
    const storedAi = stored.ai as unknown as Record<string, { api_key: string }>;
    for (const id of API_KEY_PROVIDER_IDS) {
      expect(storedAi[id]?.api_key, `stored api_key for provider "${id}"`).toBe(`secret-${id}`);
    }
  });

  it("rejects non-HTTP AI provider base URLs before they reach runtime fetches", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });

    const putRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "anthropic",
          anthropic: {
            api_key: "anthropic-key",
            base_url: "file:///tmp/anthropic",
            model: "claude-sonnet-4-6",
          },
        },
      }),
    });

    expect(putRes.status).toBe(422);
    const problem = (await putRes.json()) as { detail?: string };
    expect(problem.detail).toBe("`ai.anthropic.base_url` must use http or https");
  });

  it("does not fall through to another runtime provider when persisted provider values are invalid", () => {
    const malformedSettings = structuredClone(settingsManager.read());
    (malformedSettings.ai as unknown as { provider: string }).provider = "bogus";
    malformedSettings.ai.deepseek.api_key = "deepseek-key-that-must-not-be-used";
    (malformedSettings.ai.embeddings as unknown as { provider: string }).provider = "anthropic";

    const runtime = resolveRuntimeSettings(malformedSettings);

    expect(runtime.llmConfig).toBeNull();
    expect(runtime.embeddingConfig).toBeNull();
    expect(runtime.runtime.llm).toEqual({
      enabled: false,
      provider: "none",
      model: null,
      base_url: null,
    });
    expect(runtime.runtime.embeddings).toEqual({
      enabled: false,
      provider: "none",
      model: null,
      base_url: null,
    });
  });

  it("uses the Anthropic Messages API request shape for enrichment", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });

    const settingsRes = await app.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          provider: "anthropic",
          anthropic: {
            api_key: "anthropic-key",
            base_url: "https://api.anthropic.com",
            model: "claude-sonnet-4-6",
          },
          embeddings: { provider: "ollama", model: "nomic-embed-text" },
        },
      }),
    });
    expect(settingsRes.status).toBe(200);

    const bookmarkId = crypto.randomUUID();
    const url = "https://example.com/anthropic-runtime";
    db.run(
      `INSERT INTO bookmarks (id, url, domain, title, status)
       VALUES (?, ?, ?, ?, 'saved')`,
      [bookmarkId, url, "example.com", "Anthropic Runtime"]
    );

    const llmRequests: Array<{
      url: string;
      headers: Headers;
      body: Record<string, unknown>;
    }> = [];
    globalThis.fetch = (async (input, init) => {
      const urlString = requestUrl(input);

      if (urlString === url) {
        return makeHtmlResponse(
          `<html><head><title>Anthropic Runtime</title></head>
           <body><article><p>Anthropic should use the Messages API adapter.</p></article></body></html>`,
          url
        );
      }

      if (urlString.endsWith("/v1/messages")) {
        llmRequests.push({
          url: urlString,
          headers: requestHeaders(input, init),
          body: requestJsonBody(init),
        });
        return jsonResponse({
          content: [
            {
              type: "text",
              text: JSON.stringify({
                summary: "Summary from Anthropic.",
                tags: ["anthropic", "runtime"],
                category: "Article",
                confidence: 0.9,
              }),
            },
          ],
        });
      }

      if (urlString.endsWith("/embeddings")) {
        return jsonResponse({ data: [{ embedding: [0.2, 0.3, 0.4] }] });
      }

      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    await runPipeline(db, { bookmarkId, url });

    const content = db
      .query<{ summary: string | null }, [string]>(
        "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
      )
      .get(bookmarkId);
    expect(content?.summary).toBe("Summary from Anthropic.");

    expect(llmRequests).toHaveLength(1);
    const request = llmRequests[0];
    expect(request.url).toBe("https://api.anthropic.com/v1/messages");
    expect(request.headers.get("x-api-key")).toBe("anthropic-key");
    expect(request.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(request.body.model).toBe("claude-sonnet-4-6");
    expect(request.body.max_tokens).toBe(4096);
    expect(request.body.system).toBeString();
    expect(request.body.messages).toEqual([
      expect.objectContaining({
        role: "user",
        content: expect.stringContaining("Title: Anthropic Runtime"),
      }),
    ]);
    expect(request.body).not.toHaveProperty("response_format");
  });

  it("tests new OpenAI-compatible providers through their resolved endpoints", async () => {
    const app = createApp({
      db,
      queue: new JobQueue(),
      startTime: new Date(),
      version: "0.0.0-test",
    });

    const cases = [
      {
        provider: "openrouter",
        patch: {
          openrouter: {
            api_key: "openrouter-key",
            base_url: "https://openrouter.ai/api/v1",
            model: "openai/gpt-latest",
          },
        },
        expectedUrl: "https://openrouter.ai/api/v1/chat/completions",
        expectedAuth: "Bearer openrouter-key",
        expectedModel: "openai/gpt-latest",
        expectedOpenRouterTitle: "Grimoire",
      },
      {
        provider: "openai_compatible",
        patch: {
          openai_compatible: {
            api_key: "custom-key",
            base_url: "https://llm.example.test/v1/",
            model: "custom-chat",
          },
        },
        expectedUrl: "https://llm.example.test/v1/chat/completions",
        expectedAuth: "Bearer custom-key",
        expectedModel: "custom-chat",
        expectedOpenRouterTitle: null,
      },
      {
        provider: "deepseek",
        patch: {
          deepseek: {
            api_key: "deepseek-key",
            base_url: "https://api.deepseek.com",
            model: "deepseek-v4-flash",
          },
        },
        expectedUrl: "https://api.deepseek.com/chat/completions",
        expectedAuth: "Bearer deepseek-key",
        expectedModel: "deepseek-v4-flash",
        expectedOpenRouterTitle: null,
      },
      {
        provider: "cheaperinference",
        patch: {
          cheaperinference: {
            api_key: "cheaperinference-key",
            base_url: "https://api.cheaperinference.com/v1",
            model: "gpt-5.4-mini",
          },
        },
        expectedUrl: "https://api.cheaperinference.com/v1/chat/completions",
        expectedAuth: "Bearer cheaperinference-key",
        expectedModel: "gpt-5.4-mini",
        expectedOpenRouterTitle: null,
      },
      {
        provider: "requesty",
        patch: {
          requesty: {
            api_key: "requesty-key",
            base_url: "https://router.requesty.ai/v1",
            model: "openai/gpt-4o-mini",
          },
        },
        expectedUrl: "https://router.requesty.ai/v1/chat/completions",
        expectedAuth: "Bearer requesty-key",
        expectedModel: "openai/gpt-4o-mini",
        expectedOpenRouterTitle: null,
      },
      {
        provider: "bf16",
        patch: {
          bf16: {
            api_key: "sk-bf16-v1-test",
            base_url: "https://api.bf16.ai/v1",
            model: "deepseek/deepseek-v4.1-flash-uncensored",
          },
        },
        expectedUrl: "https://api.bf16.ai/v1/chat/completions",
        expectedAuth: "Bearer sk-bf16-v1-test",
        expectedModel: "deepseek/deepseek-v4.1-flash-uncensored",
        expectedOpenRouterTitle: null,
      },
      {
        provider: "litellm",
        patch: {
          litellm: {
            api_key: "sk-litellm-virtual-key",
            base_url: "http://localhost:4000/",
            model: "claude-sonnet",
          },
        },
        expectedUrl: "http://localhost:4000/chat/completions",
        expectedAuth: "Bearer sk-litellm-virtual-key",
        expectedModel: "claude-sonnet",
        expectedOpenRouterTitle: null,
      },
      {
        // A proxy without a master key: the virtual key is optional.
        provider: "litellm",
        patch: {
          litellm: {
            api_key: "",
            base_url: "http://litellm.internal:4000",
            model: "gemini-flash",
          },
        },
        expectedUrl: "http://litellm.internal:4000/chat/completions",
        expectedAuth: null,
        expectedModel: "gemini-flash",
        expectedOpenRouterTitle: null,
      },
    ];

    for (const testCase of cases) {
      const putRes = await app.request("/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ai: {
            provider: testCase.provider,
            ...testCase.patch,
          },
        }),
      });
      expect(putRes.status).toBe(200);

      const requests: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
      globalThis.fetch = (async (input, init) => {
        requests.push({
          url: requestUrl(input),
          headers: requestHeaders(input, init),
          body: requestJsonBody(init),
        });
        return jsonResponse({ choices: [{ message: { content: "pong" } }] });
      }) as typeof fetch;

      const testRes = await app.request("/settings/test-ai", { method: "POST" });
      expect(testRes.status).toBe(200);
      const testJson = (await testRes.json()) as { ok: boolean };
      expect(testJson.ok).toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0].url).toBe(testCase.expectedUrl);
      expect(requests[0].headers.get("authorization")).toBe(testCase.expectedAuth);
      expect(requests[0].headers.get("x-openrouter-title")).toBe(testCase.expectedOpenRouterTitle);
      expect(requests[0].body.model).toBe(testCase.expectedModel);
      expect(requests[0].body.messages).toEqual([{ role: "user", content: "ping" }]);
      expect(requests[0].body.max_tokens).toBe(16);
      expect(requests[0].body.thinking).toEqual(testCase.provider === "deepseek" ? { type: "disabled" } : undefined);
    }
  });
});
