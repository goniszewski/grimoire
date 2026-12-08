// e2e/real-daemon/core-journey.spec.ts
//
// TASK-140: core journey against a REAL daemon (see ./harness.ts). The daemon
// runs with a temporary DATA_DIR on a free loopback port, AI is disabled, and
// the built frontend is served by the daemon itself — no request is mocked.
//
// External network stays deterministic by construction: saved URLs are
// syntactically public `.example.com` hosts whose fetch result is never
// asserted on. Retrieval assertions use titles set through the real API, which
// are indexed by FTS5 regardless of fetch outcome.

import { test, expect, openLibrary, searchLibrary, uniqueToken, type RealDaemonHandle } from "./harness";
import type { Page } from "@playwright/test";
import { readdirSync } from "node:fs";

test.describe.configure({ mode: "serial" });

interface ApiEnvelope<T> {
  data: T;
}

interface BookmarkRow {
  id: string;
  url: string;
  title: string | null;
  is_archived: 0 | 1;
  is_trashed: 0 | 1;
}

async function listBookmarks(page: Page, baseURL: string, archived = false): Promise<BookmarkRow[]> {
  const res = await page.request.get(`${baseURL}/bookmarks?limit=100${archived ? "&archived=true" : ""}`);
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as ApiEnvelope<{ data: BookmarkRow[] }> | { data: BookmarkRow[] };
  const data = (body as ApiEnvelope<{ data: BookmarkRow[] }>).data;
  return Array.isArray(data) ? data : data.data;
}

async function findBookmarkByUrl(page: Page, baseURL: string, url: string): Promise<BookmarkRow | undefined> {
  const rows = await listBookmarks(page, baseURL);
  return rows.find((row) => row.url === url);
}

async function searchApi(page: Page, baseURL: string, q: string): Promise<BookmarkRow[]> {
  const res = await page.request.get(`${baseURL}/search?q=${encodeURIComponent(q)}&mode=keyword&limit=20`);
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as { data: BookmarkRow[] };
  return body.data;
}

/** Save a bookmark through the real UI and return its id via the real API. */
async function saveViaUi(page: Page, baseURL: string, url: string): Promise<string> {
  await openLibrary(page, baseURL);
  await page.getByRole("button", { name: /add (your first )?bookmark/i }).first().click();
  await page.getByPlaceholder("https://example.com/article").fill(url);
  await page.getByRole("button", { name: /save bookmark/i }).click();
  await expect(page.getByText(new URL(url).hostname).first()).toBeVisible({ timeout: 10_000 });
  const saved = await findBookmarkByUrl(page, baseURL, url);
  expect(saved, `bookmark ${url} should exist in the real daemon`).toBeDefined();
  return saved!.id;
}

test("first launch: daemon health, SPA served by the daemon, guided tour dismissed", async ({ page, realDaemon }) => {
  const { baseURL } = realDaemon;

  const health = await page.request.get(`${baseURL}/health`);
  expect(health.ok()).toBeTruthy();
  const healthBody = await health.json();
  expect(healthBody.status).toBe("ok");
  expect(typeof healthBody.version).toBe("string");

  const index = await page.request.get(`${baseURL}/`);
  expect(index.ok()).toBeTruthy();
  expect(index.headers()["content-type"]).toContain("text/html");

  await page.goto(`${baseURL}/`);
  // First launch in a fresh profile shows the guided tour over the library.
  const skip = page.getByRole("button", { name: "Skip tour" });
  await expect(skip).toBeVisible({ timeout: 15_000 });
  await skip.click();
  await expect(skip).not.toBeVisible();
  const dismissed = await page.evaluate(() => localStorage.getItem("littleimp_guided_tour_dismissed"));
  expect(dismissed).toBe("true");
  await expect(page.getByText(/add your first bookmark/i).first()).toBeVisible({ timeout: 10_000 });
});

test("save-to-retrieve journey crosses the real frontend, API, and database", async ({ page, realDaemon }) => {
  const { baseURL } = realDaemon;
  const token = uniqueToken("save");
  const url = `https://${token}.example.com/article`;
  const title = `Saved ${token}`;

  const id = await saveViaUi(page, baseURL, url);

  // Give the bookmark a deterministic, searchable title through the real API.
  const patch = await page.request.put(`${baseURL}/bookmarks/${id}`, { data: { title } });
  expect(patch.ok()).toBeTruthy();

  // Keyword retrieval over the real API (FTS5 over the title).
  const hits = await searchApi(page, baseURL, token);
  expect(hits.some((hit) => hit.id === id)).toBeTruthy();

  // Keyword retrieval through the real frontend search box.
  await searchLibrary(page, token);
  await expect(page.getByText(title).first()).toBeVisible({ timeout: 10_000 });

  // Bookmark detail shows the saved URL as a link.
  await page.getByText(title).first().click();
  await expect(page.getByRole("link", { name: new RegExp(token) }).first()).toBeVisible({ timeout: 5_000 });

  // The detail endpoint itself returns the row from SQLite.
  const detail = await page.request.get(`${baseURL}/bookmarks/${id}`);
  expect(detail.ok()).toBeTruthy();
  const detailBody = (await detail.json()) as ApiEnvelope<BookmarkRow>;
  expect(detailBody.data.url).toBe(url);
});

test("archive and restore through the real daemon", async ({ page, realDaemon }) => {
  const { baseURL } = realDaemon;
  const token = uniqueToken("arch");
  const url = `https://${token}.example.com/page`;
  const title = `Archived ${token}`;

  const post = await page.request.post(`${baseURL}/bookmarks`, { data: { url } });
  expect(post.status()).toBe(201);
  const created = (await post.json()) as ApiEnvelope<BookmarkRow>;
  const id = created.data.id;
  const patch = await page.request.put(`${baseURL}/bookmarks/${id}`, { data: { title } });
  expect(patch.ok()).toBeTruthy();

  // Archive through the real API (the card menu is covered by the mocked
  // suite; against the live daemon the ingest pipeline keeps the card
  // re-rendering, which makes the Radix menu item unstable to click).
  const archive = await page.request.put(`${baseURL}/bookmarks/${id}`, { data: { is_archived: 1 } });
  expect(archive.ok()).toBeTruthy();

  // Real API state: active list no longer has it, archived list does.
  expect(await findBookmarkByUrl(page, baseURL, url)).toBeUndefined();
  const archivedRows = await listBookmarks(page, baseURL, true);
  expect(archivedRows.some((row) => row.id === id)).toBeTruthy();

  // The frontend reflects the archived state: gone from the library feed…
  await openLibrary(page, baseURL);
  await expect(page.getByText(title).first()).not.toBeVisible({ timeout: 10_000 });

  // …and present on the archive page, where the UI restore button works.
  await page.goto(`${baseURL}/archive`);
  await expect(page.getByText(title).first()).toBeVisible({ timeout: 10_000 });
  await page.getByTitle("Restore to library").first().click();
  await page.goto(`${baseURL}/`);
  await searchLibrary(page, token);
  await expect(page.getByText(title).first()).toBeVisible({ timeout: 10_000 });
  const restored = await findBookmarkByUrl(page, baseURL, url);
  expect(restored?.is_archived).toBe(0);
});

test("export and import round-trip through the real daemon", async ({ page, realDaemon }) => {
  const { baseURL } = realDaemon;
  const exportToken = uniqueToken("exp");
  const exportUrl = `https://${exportToken}.example.com/exported`;
  await page.request.post(`${baseURL}/bookmarks`, { data: { url: exportUrl } });

  // Export crosses the real database.
  const exportRes = await page.request.get(`${baseURL}/export?format=json`);
  expect(exportRes.ok()).toBeTruthy();
  const exported = (await exportRes.json()) as Array<{ url: string }>;
  expect(exported.some((row) => row.url === exportUrl)).toBeTruthy();

  // Import a Netscape bookmark file through the real API (background job).
  const importToken = uniqueToken("imp");
  const importUrl = `https://${importToken}.example.com/imported`;
  const importTitle = `Imported ${importToken}`;
  const netscape = [
    "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    "<META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">",
    "<DL><p>",
    `  <DT><A HREF="${importUrl}">${importTitle}</A>`,
    "</DL><p>",
  ].join("\n");
  const importRes = await page.request.post(`${baseURL}/import`, {
    multipart: {
      file: { name: "bookmarks.html", mimeType: "text/html", buffer: Buffer.from(netscape, "utf8") },
      duplicatePolicy: JSON.stringify({ mode: "skip" }),
    },
  });
  expect(importRes.ok()).toBeTruthy();
  const importBody = (await importRes.json()) as ApiEnvelope<{ importId: string; total: number }>;
  expect(importBody.data.total).toBeGreaterThanOrEqual(1);

  // The import runs in the background; poll the real list until it lands.
  await expect
    .poll(async () => (await findBookmarkByUrl(page, baseURL, importUrl))?.id, {
      timeout: 20_000,
      intervals: [250, 500, 1000],
      message: `imported bookmark ${importUrl} should appear in the real daemon`,
    })
    .toBeDefined();
  const imported = await findBookmarkByUrl(page, baseURL, importUrl);
  expect(imported).toBeDefined();

  // The imported title is searchable through the real search API.
  const hits = await searchApi(page, baseURL, importToken);
  expect(hits.some((hit) => hit.id === imported!.id)).toBeTruthy();
});

test("capture boundary: token auth, success, duplicate, and rejection cases", async ({ page, realDaemon }) => {
  const { baseURL } = realDaemon;
  const token = uniqueToken("cap");
  const url = `https://${token}.example.com/captured`;
  const title = `Captured ${token}`;

  // Load the daemon-served SPA so the capture fetch below runs same-origin,
  // exactly like a browser capture client (bookmarklet/extension) would.
  await openLibrary(page, baseURL);

  // Managed integration token via the real API.
  const tokenRes = await page.request.post(`${baseURL}/integration-tokens`, { data: { name: `e2e-${token}` } });
  expect(tokenRes.status()).toBe(201);
  const tokenBody = (await tokenRes.json()) as ApiEnvelope<{ token: string }>;
  const bearer = tokenBody.data.token;

  const capture = (payload: Record<string, unknown>, auth?: string) =>
    page.evaluate(
      async ({ baseURL: base, payload: body, auth: authorization }) => {
        const res = await fetch(`${base}/capture`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(authorization ? { authorization: `Bearer ${authorization}` } : {}),
          },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: await res.json() };
      },
      { baseURL, payload, auth: auth }
    );

  // Happy path from the browser: 201 + created bookmark with our metadata.
  const first = await capture({ url, title, tags: ["e2e"], notes: `note ${token}`, source: { client: "e2e-test" } }, bearer);
  expect(first.status).toBe(201);
  const firstBody = first.body as ApiEnvelope<{ created: boolean; bookmark: BookmarkRow }>;
  expect(firstBody.data.created).toBe(true);
  expect(firstBody.data.bookmark.url).toBe(url);

  // Duplicate capture is a 200 with created=false, not a second row.
  const dup = await capture({ url }, bearer);
  expect(dup.status).toBe(200);
  expect((dup.body as ApiEnvelope<{ created: boolean }>).data.created).toBe(false);

  // Rejections stay honest: no token -> 401, private/loopback -> 422, garbage -> 422.
  expect((await capture({ url: `https://${token}-b.example.com/x` })).status).toBe(401);
  expect((await capture({ url: "http://127.0.0.1:9/private" }, bearer)).status).toBe(422);
  expect((await capture({ url: "not-a-url" }, bearer)).status).toBe(422);

  // Captured bookmark is retrievable through the real search API.
  const hits = await searchApi(page, baseURL, token);
  expect(hits.some((hit) => hit.url === url)).toBeTruthy();
});

test("data survives a daemon restart", async ({ page, realDaemon }) => {
  const { baseURL, dataDir } = realDaemon as RealDaemonHandle;
  const token = uniqueToken("rst");
  const url = `https://${token}.example.com/persisted`;
  const title = `Persisted ${token}`;

  const post = await page.request.post(`${baseURL}/bookmarks`, { data: { url } });
  expect(post.status()).toBe(201);
  const created = (await post.json()) as ApiEnvelope<BookmarkRow>;
  await page.request.put(`${baseURL}/bookmarks/${created.data.id}`, { data: { title } });

  // The SQLite database really lives under the isolated temp DATA_DIR.
  expect(readdirSync(dataDir).some((name) => name.endsWith(".db"))).toBeTruthy();

  await realDaemon.restart();

  // Health is back on the same port, served by the new process.
  const health = await page.request.get(`${baseURL}/health`);
  expect(health.ok()).toBeTruthy();

  // API-level persistence.
  const after = await findBookmarkByUrl(page, baseURL, url);
  expect(after, "bookmark must survive the restart").toBeDefined();
  const hits = await searchApi(page, baseURL, token);
  expect(hits.some((hit) => hit.id === after!.id)).toBeTruthy();

  // UI-level persistence: the rebuilt frontend finds it after reload.
  await openLibrary(page, baseURL);
  await searchLibrary(page, token);
  await expect(page.getByText(title).first()).toBeVisible({ timeout: 10_000 });
});
