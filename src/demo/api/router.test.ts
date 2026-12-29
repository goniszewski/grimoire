import { beforeEach, describe, expect, it } from "vitest";
import { handleDemoRequest } from "./router";
import { getDemoState, resetDemoState } from "./state";

async function request(path: string, init?: RequestInit): Promise<Response> {
  return handleDemoRequest(new Request(`http://demo.test/__api${path}`, init));
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await request(path, init);
  return response.json() as Promise<T>;
}

describe("public demo API", () => {
  beforeEach(() => {
    resetDemoState();
  });

  it("lists only active fixture bookmarks and preserves pagination metadata", async () => {
    const response = await json<{
      data: Array<{ id: string }>;
      pagination: { total: number; limit: number; offset: number; has_more: boolean };
    }>("/bookmarks?limit=2");

    expect(response.pagination).toEqual({ total: 26, limit: 2, offset: 0, has_more: true });
    expect(response.data).toHaveLength(2);
    expect(response.data.every((bookmark) => bookmark.id !== "demo-029")).toBe(true);
  });

  it("mirrors the daemon aggregate list caps and the trash total", async () => {
    type Aggregates = {
      data: {
        tags: Array<{ name: string; count: number }>;
        tags_total: number;
        tags_truncated: boolean;
        domains: Array<{ domain: string; count: number }>;
        domains_total: number;
        domains_truncated: boolean;
      };
    };
    const full = await json<Aggregates>("/bookmarks/aggregates");
    expect(full.data.tags_truncated).toBe(false);
    expect(full.data.tags).toHaveLength(full.data.tags_total);
    const counts = full.data.tags.map((tag) => tag.count);
    expect(counts).toEqual([...counts].sort((left, right) => right - left));

    // `limit` is the listing page size and must not cap the lists.
    const forwarded = await json<Aggregates>("/bookmarks/aggregates?limit=1");
    expect(forwarded.data).toEqual(full.data);

    const capped = await json<Aggregates>("/bookmarks/aggregates?list_limit=1");
    expect(capped.data.tags).toEqual(full.data.tags.slice(0, 1));
    expect(capped.data.tags_total).toBe(full.data.tags_total);
    expect(capped.data.tags_truncated).toBe(full.data.tags_total > 1);
    expect(capped.data.domains).toHaveLength(1);
    expect(capped.data.domains_truncated).toBe(full.data.domains_total > 1);

    await request("/bookmarks/demo-001", { method: "DELETE" });
    const trash = await json<{ data: Array<{ id: string }>; pagination: { total: number; has_more: boolean } }>("/trash");
    expect(trash.pagination.total).toBe(trash.data.length);
    expect(trash.data.map((bookmark) => bookmark.id)).toContain("demo-001");
    expect(trash.pagination.has_more).toBe(false);
  });

  it("breaks aggregate count ties in SQLite BINARY order, not locale order", async () => {
    const state = getDemoState();
    state.bookmarks = state.bookmarks.filter((bookmark) => bookmark.is_trashed === 0).slice(0, 3);
    state.bookmarks[0].tags = ["beta", "Zulu"];
    state.bookmarks[1].tags = ["alpha", "Zulu"];
    state.bookmarks[2].tags = ["alpha", "beta"];
    state.bookmarks.forEach((bookmark, index) => {
      bookmark.is_archived = 0;
      bookmark.domain = ["same.example", "Upper.example", "zzz.example"][index];
    });

    const result = await json<{ data: { tags: Array<{ name: string }>; domains: Array<{ domain: string }> } }>(
      "/bookmarks/aggregates"
    );
    // localeCompare would give alpha, beta, Zulu.
    expect(result.data.tags.map((tag) => tag.name)).toEqual(["Zulu", "alpha", "beta"]);
    expect(result.data.domains.map((row) => row.domain)).toEqual(["Upper.example", "same.example", "zzz.example"]);
  });

  it("searches fixture metadata and returns readable bookmark detail content", async () => {
    const search = await json<{ data: Array<{ id: string }> }>("/search?q=sqlite");
    expect(search.data.map((bookmark) => bookmark.id)).toContain("demo-007");
    expect(search.data.map((bookmark) => bookmark.id)).toContain("demo-009");

    const detail = await json<{
      data: { id: string; content: { markdown: string } | null; media: { favicon: null; screenshot: null; images: [] } };
    }>("/bookmarks/demo-009");
    expect(detail.data.id).toBe("demo-009");
    expect(detail.data.content?.markdown).toContain("SQLite foreign key support");
    expect(detail.data.media).toEqual({ favicon: null, screenshot: null, images: [] });
  });

  it("supports session mutations while keeping provider-backed modes unavailable", async () => {
    const created = await json<{ data: { id: string; tags: string[] } }>("/bookmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/demo-session" }),
    });
    expect(created.data.id).toBe("demo-session-31");
    expect(created.data.tags).toEqual(["session", "demo"]);

    const hybrid = await request("/search?q=demo&mode=hybrid");
    expect(hybrid.status).toBe(422);
    await expect(hybrid.json()).resolves.toMatchObject({ title: "Search mode unavailable" });

    const settingsUpdate = await request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ai_enabled: true }),
    });
    expect(settingsUpdate.status).toBe(501);
  });

  it("keeps session bookmark ids unique after deleting an earlier session bookmark", async () => {
    const first = await json<{ data: { id: string } }>("/bookmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/first-session" }),
    });
    const second = await json<{ data: { id: string } }>("/bookmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/second-session" }),
    });

    expect(first.data.id).toBe("demo-session-31");
    expect(second.data.id).toBe("demo-session-32");

    await request(`/bookmarks/${first.data.id}`, { method: "DELETE" });
    await request(`/bookmarks/${first.data.id}/permanent`, { method: "DELETE" });

    const third = await json<{ data: { id: string } }>("/bookmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/third-session" }),
    });

    expect(third.data.id).toBe("demo-session-33");
    expect(third.data.id).not.toBe(second.data.id);
  });

  it("returns related bookmarks and a download response for export", async () => {
    const related = await json<{ data: Array<{ id: string }> }>("/bookmarks/demo-009/related");
    expect(related.data.length).toBeGreaterThan(0);
    expect(related.data.map((bookmark) => bookmark.id)).not.toContain("demo-009");

    const exportResponse = await request("/export?format=json");
    expect(exportResponse.status).toBe(200);
    expect(exportResponse.headers.get("content-disposition")).toContain("grimoire-demo.json");
    await expect(exportResponse.json()).resolves.toHaveLength(26);
  });
  it("applies every repeated tag filter with tag_match all or any", async () => {
    type Row = { id: string; tags: string[] };
    const all = await json<{ data: Row[] }>("/bookmarks?limit=100");
    const counts = new Map<string, number>();
    for (const bookmark of all.data) for (const tag of bookmark.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    const [first, second] = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    const expectedAll = all.data.filter((b) => b.tags.includes(first) && b.tags.includes(second)).map((b) => b.id);
    const expectedAny = all.data.filter((b) => b.tags.includes(first) || b.tags.includes(second)).map((b) => b.id);
    const q = `tag=${encodeURIComponent(first)}&tag=${encodeURIComponent(second)}`;

    const matchAll = await json<{ data: Row[] }>(`/bookmarks?limit=100&${q}`);
    expect(matchAll.data.map((b) => b.id).sort()).toEqual([...expectedAll].sort());
    const matchAny = await json<{ data: Row[] }>(`/bookmarks?limit=100&${q}&tag_match=any`);
    expect(matchAny.data.map((b) => b.id).sort()).toEqual([...expectedAny].sort());
    expect(expectedAny.length).toBeGreaterThan(expectedAll.length);
  });

  it("filters saved and last-opened dates by the UTC instants the app sends", async () => {
    type Rows = { data: Array<{ created_at: string; last_opened_at: string | null }> };
    const window = await json<Rows>(
      `/bookmarks?limit=100&date_from=${encodeURIComponent("2026-08-20T12:00:00Z")}&date_to=${encodeURIComponent("2026-08-20T23:59:59Z")}`
    );
    expect(window.data.length).toBeGreaterThan(0);
    for (const row of window.data) {
      expect(Date.parse(row.created_at)).toBeGreaterThanOrEqual(Date.parse("2026-08-20T12:00:00Z"));
      expect(Date.parse(row.created_at)).toBeLessThanOrEqual(Date.parse("2026-08-20T23:59:59.999Z"));
    }
    expect(window.data.map((row) => row.created_at)).toContain("2026-08-20T15:20:00.000Z");

    // Plain dates from older clients still cover the whole UTC day.
    const day = await json<Rows>("/bookmarks?limit=100&date_from=2026-08-20&date_to=2026-08-20");
    expect(day.data.map((row) => row.created_at)).toContain("2026-08-20T15:20:00.000Z");
    expect(day.data.every((row) => row.created_at.startsWith("2026-08-20"))).toBe(true);

    const opened = await json<Rows>(
      `/bookmarks?limit=100&last_opened_from=${encodeURIComponent("2026-08-20T16:00:00Z")}&last_opened_to=${encodeURIComponent("2026-08-20T16:05:00Z")}`
    );
    expect(opened.data.map((row) => row.last_opened_at)).toEqual(["2026-08-20T16:05:00.000Z"]);
  });
});
