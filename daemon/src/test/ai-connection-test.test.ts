import { afterEach, describe, expect, it } from "bun:test";
import { testProviderConnection, type ProviderLlmConfig } from "../ai/llm-provider.js";

const config: ProviderLlmConfig = {
  kind: "openai-compatible",
  provider: "openrouter",
  baseUrl: "https://llm.example/v1",
  apiKey: "key",
  model: "reasoning-model",
};

const originalFetch = globalThis.fetch;

function mockFetch(status: number, body: unknown): { calls: number } {
  const seen = { calls: 0 };
  globalThis.fetch = (async () => {
    seen.calls += 1;
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return seen;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("AI provider connection test", () => {
  it("passes when a reasoning model spends its token budget before writing text", async () => {
    const seen = mockFetch(200, { choices: [{ finish_reason: "length", message: { content: "" } }] });
    await testProviderConnection(config);
    expect(seen.calls).toBe(1);
  });

  it("sends a single request when rate limited, so it does not use up the quota", async () => {
    const seen = mockFetch(429, { error: { message: "Rate limit exceeded" } });
    await expect(testProviderConnection(config)).rejects.toThrow("HTTP 429");
    expect(seen.calls).toBe(1);
  });

  it("fails when the endpoint answers without a chat completion", async () => {
    mockFetch(200, { hello: "world" });
    await expect(testProviderConnection(config)).rejects.toThrow("empty content");
  });
});
