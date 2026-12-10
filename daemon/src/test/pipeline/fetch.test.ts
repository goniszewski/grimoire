/**
 * Unit tests for the fetch stage (pipeline/fetcher.ts).
 *
 * All external HTTP calls are intercepted by patching globalThis.fetch.
 */

import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { fetchPage } from "../../pipeline/fetcher.js";
import { mockFetch } from "../helpers/fetch.js";

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Build a minimal Response-like object that fetch would return. */
function makeResponse(
  opts: {
    status?: number;
    statusText?: string;
    url?: string;
    contentType?: string;
    body?: string;
    bytes?: Uint8Array;
    contentLength?: string;
  } = {}
): Response {
  const {
    status = 200,
    statusText = "OK",
    url = "https://example.com/page",
    contentType = "text/html; charset=utf-8",
    body = "<html><body>Hello</body></html>",
    bytes,
    contentLength,
  } = opts;

  const headers = new Headers({ "content-type": contentType });
  if (contentLength !== undefined) headers.set("content-length", contentLength);

  const rawBody = bytes ?? new TextEncoder().encode(body);

  // Build a ReadableStream that yields the body bytes and then closes.
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(rawBody);
      controller.close();
    },
  });

  return new Response(stream, {
    status,
    statusText,
    headers,
  }) as Response & { readonly url: string };
}

/** Wrap a Response to override the read-only `url` property. */
function withUrl(res: Response, url: string): Response {
  return new Proxy(res, {
    get(target, prop) {
      if (prop === "url") return url;
      const val = (target as unknown as Record<string | symbol, unknown>)[prop];
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("fetchPage", () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // ── Happy path ──────────────────────────────────────────────────────────

  it("returns html body and finalUrl for a valid URL", async () => {
    const html = "<html><body>Hello World</body></html>";
    globalThis.fetch = mockFetch(async () =>
      withUrl(makeResponse({ body: html }), "https://example.com/page")
    );

    const result = await fetchPage("https://example.com/page");

    expect(result.html).toBe(html);
    expect(result.finalUrl).toBe("https://example.com/page");
    expect(result.contentType).toContain("text/html");
  });

  // ── Non-200 response ────────────────────────────────────────────────────

  it("throws on HTTP 404 response", async () => {
    globalThis.fetch = mockFetch(async () =>
      withUrl(makeResponse({ status: 404, statusText: "Not Found" }), "https://example.com/missing")
    );

    await expect(fetchPage("https://example.com/missing")).rejects.toThrow("HTTP 404");
  });

  it("throws on HTTP 500 response", async () => {
    globalThis.fetch = mockFetch(async () =>
      withUrl(makeResponse({ status: 500, statusText: "Internal Server Error" }), "https://example.com/err")
    );

    await expect(fetchPage("https://example.com/err")).rejects.toThrow("HTTP 500");
  });

  // ── Network timeout ─────────────────────────────────────────────────────

  it("throws when fetch aborts due to timeout signal", async () => {
    // Simulate a fetch that respects the AbortSignal and rejects when it fires.
    // fetchPage passes an AbortController signal tied to a 20 s timer; we
    // immediately abort via the signal to avoid waiting 20 s in tests.
    globalThis.fetch = mockFetch(async (_url, opts) => {
      const signal = opts?.signal as AbortSignal | undefined;
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
        if (signal?.aborted) {
          abort();
          return;
        }
        signal?.addEventListener("abort", abort);
        // Trigger abort on next microtask to let fetchPage attach its listener first
        Promise.resolve().then(abort);
      });
    });

    await expect(fetchPage("https://example.com/slow")).rejects.toThrow(/aborted/i);
  });

  it("sends the current Grimoire user-agent", async () => {
    let userAgent = "";
    globalThis.fetch = mockFetch(async (_input, init) => {
      userAgent = new Headers(init?.headers).get("user-agent") ?? "";
      return makeResponse();
    });

    await fetchPage("https://example.com/page");

    expect(userAgent).toMatch(/^Mozilla\/5\.0 \(compatible; Grimoire\/[\d.]+; \+https:\/\/github\.com\/goniszewski\/grimoire\)$/);
  });

  // ── Redirects ───────────────────────────────────────────────────────────

  it("follows redirects and returns the final URL", async () => {
    const html = "<html><body>Redirected</body></html>";
    let calls = 0;
    globalThis.fetch = mockFetch(async (input) => {
      calls += 1;
      const url = String(input);
      if (url === "https://example.com/original") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://example.com/final" },
        });
      }
      return withUrl(makeResponse({ body: html }), "https://example.com/final");
    });

    const result = await fetchPage("https://example.com/original");

    expect(calls).toBe(2);
    expect(result.finalUrl).toBe("https://example.com/final");
    expect(result.html).toBe(html);
  });

  it("blocks redirects to private hosts before following them", async () => {
    let followedPrivate = false;
    globalThis.fetch = mockFetch(async (input) => {
      const url = String(input);
      if (url.includes("127.0.0.1") || url.includes("192.168.")) {
        followedPrivate = true;
        return makeResponse();
      }
      return new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/secret" },
      });
    });

    await expect(fetchPage("https://example.com/open-redirect")).rejects.toThrow(/private|invalid host/i);
    expect(followedPrivate).toBe(false);
  });

  it("rejects URLs with embedded credentials before fetching", async () => {
    let called = false;
    globalThis.fetch = mockFetch(async () => {
      called = true;
      return makeResponse();
    });
    await expect(fetchPage("https://user:pass@example.com/x")).rejects.toThrow(/credentials/i);
    expect(called).toBe(false);
  });

  // ── Private-host guard ──────────────────────────────────────────────────

  it("throws for loopback URLs without making a network call", async () => {
    let called = false;
    globalThis.fetch = mockFetch(async () => {
      called = true;
      return makeResponse();
    });

    await expect(fetchPage("http://localhost/evil")).rejects.toThrow(/private host/i);
    expect(called).toBe(false);
  });

  it("throws for RFC-1918 private addresses", async () => {
    await expect(fetchPage("http://192.168.1.1/evil")).rejects.toThrow(/private host/i);
    await expect(fetchPage("http://10.0.0.1/evil")).rejects.toThrow(/private host/i);
  });

  it("throws for IPv4-mapped IPv6 private addresses", async () => {
    let called = false;
    globalThis.fetch = mockFetch(async () => {
      called = true;
      return makeResponse();
    });
    await expect(fetchPage("http://[::ffff:192.168.1.1]/evil")).rejects.toThrow(/private host/i);
    await expect(fetchPage("http://[::ffff:c0a8:101]/evil")).rejects.toThrow(/private host/i);
    expect(called).toBe(false);
  });

  it("throws for localhost with a trailing FQDN dot", async () => {
    let called = false;
    globalThis.fetch = mockFetch(async () => {
      called = true;
      return makeResponse();
    });
    await expect(fetchPage("http://localhost./evil")).rejects.toThrow(/private host/i);
    expect(called).toBe(false);
  });

  // ── Oversized response ──────────────────────────────────────────────────

  it("throws when Content-Length exceeds 10 MB", async () => {
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentLength: String(11 * 1024 * 1024) }),
        "https://example.com/big"
      )
    );

    await expect(fetchPage("https://example.com/big")).rejects.toThrow(/too large/i);
  });

  // ── Unexpected content-type ─────────────────────────────────────────────

  it("throws for non-HTML, non-PDF content types", async () => {
    globalThis.fetch = mockFetch(async () =>
      withUrl(makeResponse({ contentType: "application/json" }), "https://example.com/api")
    );

    await expect(fetchPage("https://example.com/api")).rejects.toThrow(/content-type/i);
  });

  // ── Character encoding ──────────────────────────────────────────────────

  it("decodes the body with the charset from the Content-Type header", async () => {
    // "Café" in ISO-8859-1: é is the single byte 0xE9.
    const bytes = new Uint8Array([
      ...new TextEncoder().encode("<html><head><title>Caf"),
      0xe9,
      ...new TextEncoder().encode("</title></head></html>"),
    ]);
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentType: "text/html; charset=ISO-8859-1", bytes }),
        "https://example.com/latin1"
      )
    );

    const result = await fetchPage("https://example.com/latin1");
    expect(result.html).toContain("<title>Caf\u00e9</title>");
  });

  it.each([
    '<meta charset="Shift_JIS">',
    '<meta charset = Shift_JIS>',
    '<meta content="text/html; charset = Shift_JIS" http-equiv="Content-Type">',
  ])("decodes the body with the charset from %s", async (declaration) => {
    // "日本" in Shift_JIS, declared only in the document.
    const bytes = new Uint8Array([
      ...new TextEncoder().encode(`<html><head>${declaration}<title>`),
      0x93, 0xfa, 0x96, 0x7b,
      ...new TextEncoder().encode("</title></head></html>"),
    ]);
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentType: "text/html", bytes }),
        "https://example.com/sjis"
      )
    );

    const result = await fetchPage("https://example.com/sjis");
    expect(result.html).toContain("<title>\u65e5\u672c</title>");
  });

  it("prefers a UTF-8 byte order mark over the header charset", async () => {
    const bytes = new Uint8Array([
      0xef, 0xbb, 0xbf,
      ...new TextEncoder().encode("<p>Caf\u00e9</p>"),
    ]);
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentType: "text/html; charset=ISO-8859-1", bytes }),
        "https://example.com/bom"
      )
    );

    const result = await fetchPage("https://example.com/bom");
    expect(result.html).toBe("<p>Caf\u00e9</p>");
  });

  it("falls back to UTF-8 for an unknown charset label", async () => {
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentType: "text/html; charset=bogus", body: "<p>Caf\u00e9</p>" }),
        "https://example.com/bogus"
      )
    );

    const result = await fetchPage("https://example.com/bogus");
    expect(result.html).toBe("<p>Caf\u00e9</p>");
  });

  // ── PDF ─────────────────────────────────────────────────────────────────

  it("returns bytes for PDF content type", async () => {
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // %PDF
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentType: "application/pdf", bytes: pdfBytes }),
        "https://example.com/doc.pdf"
      )
    );

    const result = await fetchPage("https://example.com/doc.pdf");
    expect(result.bytes).toBeDefined();
    expect(result.html).toBe("");
  });
  // ── Body deadline / PDF detection / chunk assembly ──────────────────────

  it("times out a response whose body stalls after the headers", async () => {
    // Shrink only the 20 s request deadline so the test stays fast.
    const realSetTimeout = globalThis.setTimeout;
    const timeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: () => void,
      ms?: number
    ) => realSetTimeout(fn, ms === 20_000 ? 20 : ms)) as typeof setTimeout);
    globalThis.fetch = mockFetch(async () => {
      const stalled = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("<html><body>partial"));
          // never closes
        },
      });
      return withUrl(
        new Response(stalled, { headers: { "content-type": "text/html" } }),
        "https://example.com/stall"
      );
    });
    try {
      await expect(fetchPage("https://example.com/stall")).rejects.toThrow(/abort/i);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("treats an HTML page at a .pdf path as HTML", async () => {
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentType: "text/html; charset=utf-8", body: "<p>viewer</p>" }),
        "https://github.com/o/r/blob/main/paper.pdf"
      )
    );
    const result = await fetchPage("https://github.com/o/r/blob/main/paper.pdf");
    expect(result.bytes).toBeUndefined();
    expect(result.html).toBe("<p>viewer</p>");
  });

  it("accepts a .pdf served as octet-stream only when it has PDF magic bytes", async () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.7 rest");
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentType: "application/octet-stream", bytes: pdfBytes }),
        "https://example.com/doc.pdf"
      )
    );
    const pdf = await fetchPage("https://example.com/doc.pdf");
    expect(pdf.bytes).toEqual(pdfBytes);

    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentType: "application/octet-stream", body: "not a pdf" }),
        "https://example.com/fake.pdf"
      )
    );
    await expect(fetchPage("https://example.com/fake.pdf")).rejects.toThrow(/content-type/i);
  });

  it("only treats exact PDF media types as PDF", async () => {
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentType: "application/pdf-annotations+json", body: "{}" }),
        "https://example.com/notes"
      )
    );
    await expect(fetchPage("https://example.com/notes")).rejects.toThrow(/content-type/i);

    const pdfBytes = new TextEncoder().encode("%PDF-1.7 rest");
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        makeResponse({ contentType: "Application/PDF; name=doc.pdf", bytes: pdfBytes }),
        "https://example.com/doc"
      )
    );
    const pdf = await fetchPage("https://example.com/doc");
    expect(pdf.bytes).toEqual(pdfBytes);
  });

  it("assembles a multi-chunk body in order", async () => {
    const parts = ["<html>", "<body>", "a".repeat(5000), "</body>", "</html>"];
    globalThis.fetch = mockFetch(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
          controller.close();
        },
      });
      return withUrl(
        new Response(stream, { headers: { "content-type": "text/html" } }),
        "https://example.com/chunks"
      );
    });
    const result = await fetchPage("https://example.com/chunks");
    expect(result.html).toBe(parts.join(""));
  });

  it("does not echo query-string secrets in error messages", async () => {
    globalThis.fetch = mockFetch(async () =>
      withUrl(
        new Response("nope", { status: 404, statusText: "Not Found" }),
        "https://example.com/x?access_token=SECRET123"
      )
    );
    const err = await fetchPage("https://example.com/x?access_token=SECRET123").catch(
      (e: Error) => e
    );
    expect(String(err)).toContain("HTTP 404");
    expect(String(err)).not.toContain("SECRET123");
  });
});
