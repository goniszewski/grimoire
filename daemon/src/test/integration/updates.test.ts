import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import * as dns from "node:dns/promises";
import { createApp } from "../../server.js";
import { JobQueue } from "../../queue.js";
import { makeTestDb } from "../helpers/db.js";
import { expectedNewerRelease, newerReleaseFixtures } from "../helpers/release-fixtures.js";
import { DEFAULT_UPDATE_SOURCE, checkForUpdates } from "../../update/service.js";
import { version as PACKAGE_VERSION } from "../../../package.json";

type FetchCall = {
  url: string;
  init?: RequestInit;
};

function releasesResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Updates API", () => {
  let app: ReturnType<typeof createApp>;
  let db: Database;
  let originalFetch: typeof globalThis.fetch;
  let calls: FetchCall[];
  let dnsLookup: ReturnType<typeof spyOn<typeof dns, "lookup">>;

  beforeEach(() => {
    // The route resolves the source host (SSRF guard) before it calls fetch.
    // Stub that lookup so results never depend on the machine's DNS answers.
    dnsLookup = spyOn(dns, "lookup").mockImplementation(
      (async () => [{ address: "93.184.216.34", family: 4 }]) as unknown as typeof dns.lookup
    );
    db = makeTestDb();
    app = createApp({ db, queue: new JobQueue(), startTime: new Date(), version: "0.0.0-test" });
    originalFetch = globalThis.fetch;
    calls = [];
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    dnsLookup.mockRestore();
    db.close();
  });

  it("GET /updates/check uses LITTLEIMP_UPDATE_SOURCE when it is set", async () => {
    const original = process.env.LITTLEIMP_UPDATE_SOURCE;
    process.env.LITTLEIMP_UPDATE_SOURCE = "https://mirror.example.com/releases";
    try {
      globalThis.fetch = (async (url, init) => {
        calls.push({ url: String(url), init });
        return releasesResponse(
          newerReleaseFixtures({ beta: "2026-05-19T10:00:00Z", stable: "2026-05-18T10:00:00Z" })
        );
      }) as typeof fetch;

      const res = await app.request(`/updates/check?channel=stable`);

      expect(res.status).toBe(200);
      expect(calls[0]?.url).toBe("https://mirror.example.com/releases");
    } finally {
      if (original === undefined) delete process.env.LITTLEIMP_UPDATE_SOURCE;
      else process.env.LITTLEIMP_UPDATE_SOURCE = original;
    }
  });

  it("GET /updates/check still rejects a private LITTLEIMP_UPDATE_SOURCE", async () => {
    const original = process.env.LITTLEIMP_UPDATE_SOURCE;
    process.env.LITTLEIMP_UPDATE_SOURCE = "http://127.0.0.1:9/releases";
    try {
      globalThis.fetch = (async (url, init) => {
        calls.push({ url: String(url), init });
        return releasesResponse([]);
      }) as typeof fetch;

      const res = await app.request(`/updates/check?channel=stable`);

      expect(res.status).toBe(422);
      expect(calls).toHaveLength(0);
    } finally {
      if (original === undefined) delete process.env.LITTLEIMP_UPDATE_SOURCE;
      else process.env.LITTLEIMP_UPDATE_SOURCE = original;
    }
  });

  it("GET /updates/check reports the newest compatible release from the default source", async () => {
    globalThis.fetch = (async (url, init) => {
      calls.push({ url: String(url), init });
      return releasesResponse(
        newerReleaseFixtures({ beta: "2026-05-19T10:00:00Z", stable: "2026-05-18T10:00:00Z" })
      );
    }) as typeof fetch;

    const res = await app.request(`/updates/check?channel=stable`);

    // Compare the body too, so a failure shows the problem detail.
    expect({ status: res.status, body: await res.clone().json() }).toMatchObject({ status: 200 });
    expect(dnsLookup).toHaveBeenCalledWith("api.github.com", { all: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(DEFAULT_UPDATE_SOURCE);
    expect(calls[0].init?.headers).toEqual({
      accept: "application/vnd.github+json",
      "user-agent": `littleimp-update-check/${PACKAGE_VERSION}`,
    });
    const json = await res.json() as {
      data: {
        current_version: string;
        update_available: boolean;
        source: string;
        channel: string;
        latest: {
          version: string;
          tag: string;
          name: string;
          prerelease: boolean;
          published_at: string;
          url: string;
        } | null;
      };
    };
    expect(json.data).toEqual({
      current_version: PACKAGE_VERSION,
      update_available: true,
      source: DEFAULT_UPDATE_SOURCE,
      channel: "stable",
      latest: expectedNewerRelease("2026-05-18T10:00:00Z"),
    });
  });

  it("GET /updates/check rejects invalid channels before calling the release source", async () => {
    globalThis.fetch = (async (url, init) => {
      calls.push({ url: String(url), init });
      return releasesResponse([]);
    }) as typeof fetch;

    const res = await app.request("/updates/check?channel=nightly");

    expect(res.status).toBe(422);
    expect(calls).toHaveLength(0);
    const problem = await res.json() as { detail?: string };
    expect(problem.detail).toContain("channel must be stable or beta");
  });

  it("GET /updates/check rejects private/loopback source query parameters", async () => {
    globalThis.fetch = (async (url, init) => {
      calls.push({ url: String(url), init });
      return releasesResponse([]);
    }) as typeof fetch;

    const res = await app.request(
      `/updates/check?source=${encodeURIComponent("http://127.0.0.1:11434/releases")}`
    );

    expect(res.status).toBe(422);
    expect(calls).toHaveLength(0);
    const problem = await res.json() as { detail?: string };
    expect(problem.detail).toContain("private or loopback");
  });

  it("GET /updates/check rejects source query parameters with embedded credentials", async () => {
    globalThis.fetch = (async (url, init) => {
      calls.push({ url: String(url), init });
      return releasesResponse([]);
    }) as typeof fetch;

    const res = await app.request(
      `/updates/check?source=${encodeURIComponent("https://user:pass@example.com/releases")}`
    );

    expect(res.status).toBe(422);
    expect(calls).toHaveLength(0);
    const problem = await res.json() as { detail?: string };
    expect(problem.detail).toContain("embedded credentials");
  });

  it("GET /updates/check accepts a public source query parameter", async () => {
    globalThis.fetch = (async (url, init) => {
      calls.push({ url: String(url), init });
      return releasesResponse(
        newerReleaseFixtures({ beta: "2026-05-19T10:00:00Z", stable: "2026-05-18T10:00:00Z" })
      );
    }) as typeof fetch;

    const res = await app.request(
      `/updates/check?channel=stable&source=${encodeURIComponent("https://mirror.example.com/releases")}`
    );

    expect(res.status).toBe(200);
    expect(calls[0]?.url).toBe("https://mirror.example.com/releases");
  });

  it("GET /updates/check includes the source and HTTP status when the release source fails", async () => {
    globalThis.fetch = (async (url, init) => {
      calls.push({ url: String(url), init });
      return releasesResponse({ message: "Not Found" }, 404);
    }) as typeof fetch;

    const res = await app.request(`/updates/check`);

    expect(res.status).toBe(502);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(DEFAULT_UPDATE_SOURCE);
    const problem = await res.json() as { detail?: string };
    expect(problem.detail).toBe(`Update source ${DEFAULT_UPDATE_SOURCE} returned 404: Not Found`);
  });

  it("checkForUpdates keeps fetching a private source when allowPrivateHosts is set (CLI local testing)", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url) => {
      urls.push(String(url));
      return releasesResponse([]);
    }) as typeof fetch;

    const result = await checkForUpdates({
      source: "http://127.0.0.1:9999/releases",
      allowPrivateHosts: true,
    });

    expect(urls).toEqual(["http://127.0.0.1:9999/releases"]);
    expect(result.source).toBe("http://127.0.0.1:9999/releases");
  });

  it("checkForUpdates rejects private sources before any fetch by default", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url) => {
      urls.push(String(url));
      return releasesResponse([]);
    }) as typeof fetch;

    await expect(
      checkForUpdates({ source: "http://127.0.0.1:9999/releases" })
    ).rejects.toThrow(/private or loopback/);

    expect(urls).toEqual([]);
  });
});
