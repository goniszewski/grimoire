/**
 * Request deadlines must cover the response body, not only the headers: a
 * provider that sends headers and then stalls must not hang the job worker.
 */
import { describe, it, expect, afterEach, spyOn } from "bun:test";
import { chatCompletion } from "../ai/llm-client.js";
import { providerChatCompletion } from "../ai/llm-provider.js";
import { getEmbedding } from "../ai/embeddings.js";
import { mockFetch } from "./helpers/fetch.js";

const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;

function stalledJsonResponse(): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"choices":'));
      // never closes
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
}

/** Compress every timer (request deadlines and retry backoff) to a few ms. */
function fastTimers() {
  return spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) =>
    realSetTimeout(fn, 5)) as typeof setTimeout);
}

describe("AI client body deadlines", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("chatCompletion gives up on a stalled body", async () => {
    const timers = fastTimers();
    globalThis.fetch = mockFetch(async () => stalledJsonResponse());
    try {
      await expect(
        chatCompletion({ baseUrl: "https://llm.example.com/v1", apiKey: "k", model: "m" }, [
          { role: "user", content: "hi" },
        ])
      ).rejects.toThrow();
    } finally {
      timers.mockRestore();
    }
  });

  it("Anthropic messages give up on a stalled body", async () => {
    const timers = fastTimers();
    globalThis.fetch = mockFetch(async () => stalledJsonResponse());
    try {
      await expect(
        providerChatCompletion(
          {
            kind: "anthropic",
            baseUrl: "https://anthropic.example.com",
            apiKey: "k",
            model: "m",
          } as Parameters<typeof providerChatCompletion>[0],
          [{ role: "user", content: "hi" }]
        )
      ).rejects.toThrow();
    } finally {
      timers.mockRestore();
    }
  });

  it("getEmbedding gives up on a stalled body", async () => {
    const timers = fastTimers();
    globalThis.fetch = mockFetch(async () => stalledJsonResponse());
    try {
      await expect(
        getEmbedding(
          { baseUrl: "https://embed.example.com/v1", apiKey: "k", model: "m" } as Parameters<
            typeof getEmbedding
          >[0],
          "text"
        )
      ).rejects.toThrow(/abort/i);
    } finally {
      timers.mockRestore();
    }
  });
});
