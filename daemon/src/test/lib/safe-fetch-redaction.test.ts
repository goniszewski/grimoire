/**
 * safe-fetch error messages reach the job-failure log and
 * pipeline_failures.message, so they must not carry query strings or
 * credentials from the requested or redirect URLs.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { fetchFollowingSafeRedirects } from "../../lib/safe-fetch.js";

let fetchBeforeTest: typeof fetch;

beforeEach(() => {
  fetchBeforeTest = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = fetchBeforeTest;
});

async function errorMessage(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected rejection");
}

describe("safe fetch error redaction", () => {
  it("redacts the input URL when the host is private", async () => {
    const message = await errorMessage(() =>
      fetchFollowingSafeRedirects("http://user:pw@127.0.0.1/admin?token=secret#frag")
    );
    expect(message).toContain("private host blocked");
    expect(message).toContain("127.0.0.1/admin");
    expect(message).not.toContain("secret");
    expect(message).not.toContain("pw");
  });

  it("redacts a hop that resolves privately", async () => {
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://internal.example.com/x?api_key=secret" },
      })) as unknown as typeof fetch;
    const message = await errorMessage(() =>
      fetchFollowingSafeRedirects("https://start.example.com/?session=abc", {
        resolveHost: async (host) =>
          host === "internal.example.com" ? ["10.0.0.5"] : ["93.184.216.34"],
      })
    );
    expect(message).toContain("internal.example.com/x");
    expect(message).not.toContain("secret");
  });

  it("redacts the source of a blocked redirect", async () => {
    globalThis.fetch = (async () =>
      new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } })) as unknown as typeof fetch;
    const message = await errorMessage(() =>
      fetchFollowingSafeRedirects("https://start.example.com/p?session=abc", {
        resolveHost: async () => ["93.184.216.34"],
      })
    );
    expect(message).toContain("blocked from: https://start.example.com/p");
    expect(message).not.toContain("session=abc");
  });

  it("redacts the input URL after too many redirects", async () => {
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://loop.example.com/next" },
      })) as unknown as typeof fetch;
    const message = await errorMessage(() =>
      fetchFollowingSafeRedirects("https://loop.example.com/start?token=secret", {
        maxRedirects: 2,
        resolveHost: async () => ["93.184.216.34"],
      })
    );
    expect(message).toContain("Too many redirects");
    expect(message).not.toContain("secret");
  });

  it("does not echo an unparseable input URL", async () => {
    const message = await errorMessage(() => fetchFollowingSafeRedirects("not a url ?token=secret"));
    expect(message).toBe("Invalid URL: [invalid-url]");
  });
});
