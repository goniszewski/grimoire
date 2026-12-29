/**
 * Date-time filter bounds must carry Z or a UTC offset (api-contract: "date-time
 * with offset"); an offset-less local time is rejected with 422 instead of being
 * silently read as UTC. Date-only bounds stay accepted.
 */
import { describe, it, expect } from "bun:test";
import { createApp } from "../../server.js";
import { JobQueue } from "../../queue.js";
import { makeTestDb } from "../helpers/db.js";

describe("date filter offsets", () => {
  const db = makeTestDb();
  const app = createApp({ db, queue: new JobQueue(db), startTime: new Date(), version: "0.0.0-test", staticDir: false });

  for (const param of ["date_from", "date_to", "last_opened_from", "last_opened_to"]) {
    it(`rejects ${param} without an offset and accepts date-only or offset values`, async () => {
      const bad = await app.request(`/bookmarks?${param}=${encodeURIComponent("2026-01-15T10:20:30")}`);
      expect(bad.status).toBe(422);
      const badSearch = await app.request(`/search?q=x&${param}=${encodeURIComponent("2026-01-15T10:20")}`);
      expect(badSearch.status).toBe(422);

      expect((await app.request(`/bookmarks?${param}=2026-01-15`)).status).toBe(200);
      expect((await app.request(`/bookmarks?${param}=${encodeURIComponent("2026-01-15T10:20:30Z")}`)).status).toBe(200);
      expect(
        (await app.request(`/bookmarks?${param}=${encodeURIComponent("2026-01-15T10:20:30+02:00")}`)).status
      ).toBe(200);
    });
  }
});
