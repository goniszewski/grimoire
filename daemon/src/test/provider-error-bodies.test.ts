/**
 * Provider error replies must not reach error messages: a hostile or broken
 * endpoint can echo the Authorization header, and these messages are logged,
 * stored with the bookmark and shown in the app.
 */
import { describe, it, expect, afterEach } from "bun:test";
import { getEmbedding } from "../ai/embeddings.js";
import { chatCompletion } from "../ai/llm-client.js";
import { mockFetch } from "./helpers/fetch.js";

const CONFIG = { baseUrl: "https://provider.test/v1", apiKey: "secret-key", model: "m" };
const ECHO = "Rejected Bearer secret-key";
const originalFetch = globalThis.fetch;

async function failureMessage(status: number, call: () => Promise<unknown>): Promise<string> {
  globalThis.fetch = mockFetch(async () => new Response(ECHO, { status }));
  try {
    await call();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("expected the call to fail");
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("embedding errors", () => {
  it.each([401, 429, 503])("keep the reply to HTTP %i out of the message", async (status) => {
    const message = await failureMessage(status, () => getEmbedding(CONFIG, "text"));
    expect(message).toContain(`HTTP ${status}`);
    expect(message).not.toContain("secret-key");
  }, 15_000);

  it("keep a reply that is not JSON out of the message", async () => {
    const message = await failureMessage(200, () => getEmbedding(CONFIG, "text"));
    expect(message).toContain("not JSON");
    expect(message).not.toContain("secret-key");
  });
});

describe("LLM errors", () => {
  it.each([401, 429, 503])("keep the reply to HTTP %i out of the message", async (status) => {
    const message = await failureMessage(status, () =>
      chatCompletion(CONFIG, [{ role: "user", content: "ping" }], { connectionTest: true })
    );
    expect(message).toBe(`HTTP ${status}`);
  });
});
