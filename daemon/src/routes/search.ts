import { Hono, Context } from "hono";
import { parseIntParam, parseStrictIntParam } from "../lib/query-params.js";
import { Database } from "bun:sqlite";
import { SearchRepository, SearchMode } from "../db/search-repository.js";
import { resolveRuntimeSettings } from "../runtime-settings.js";
import { parseBookmarkRouteFilters, parseBookmarkRouteSort } from "./bookmark-filter-query.js";

interface SearchDeps {
  db: Database;
}

function problem(c: Context, status: 400 | 403 | 422, title: string, detail?: string) {
  return c.json(
    {
      type: `https://littleimp.app/problems/${title.toLowerCase().replace(/\s+/g, "-")}`,
      title,
      status,
      detail,
    },
    status,
    { "Content-Type": "application/problem+json" }
  );
}

/**
 * A request sent by a browser that did not come from the app. Browsers mark
 * their requests with Sec-Fetch-Site or Origin; scripts send neither. Only the
 * app (and clients that pass a CORS preflight) can add the custom header.
 */
function isForeignBrowserRequest(c: Context): boolean {
  const fromBrowser = c.req.header("sec-fetch-site") !== undefined || c.req.header("origin") !== undefined;
  return fromBrowser && c.req.header("x-littleimp-frontend") !== "1";
}

export function createSearchRoute(deps: SearchDeps): Hono {
  const router = new Hono();
  const repo = new SearchRepository(deps.db);

  // GET /search?q=&mode=keyword|semantic|hybrid&tag=&domain=&category_id=&category=&date_from=&date_to=&limit=&offset=
  router.get("/search", async (c: Context) => {
    const q = c.req.query("q") ?? undefined;
    const rawMode = c.req.query("mode") ?? "keyword";
    const rawLimit = parseStrictIntParam(c.req.query("limit"), 20, 1);
    const rawOffset = parseStrictIntParam(c.req.query("offset"), 0, 0);
    if (rawLimit === null || rawOffset === null) {
      return problem(c, 422, "Unprocessable Entity", "limit must be an integer >= 1 and offset an integer >= 0");
    }
    const limit = Math.min(rawLimit, 100);
    const offset = rawOffset;
    const parsedFilters = parseBookmarkRouteFilters((name) => c.req.query(name), (name) => c.req.queries(name));
    const parsedSort = parseBookmarkRouteSort((name) => c.req.query(name));

    const validModes: SearchMode[] = ["keyword", "semantic", "hybrid"];
    if (!validModes.includes(rawMode as SearchMode)) {
      return problem(c, 422, "Unprocessable Entity", `mode must be one of: ${validModes.join(", ")}`);
    }
    if (!parsedFilters.ok) {
      return problem(c, 422, "Unprocessable Entity", parsedFilters.detail);
    }
    if (!parsedSort.ok) {
      return problem(c, 422, "Unprocessable Entity", parsedSort.detail);
    }
    const mode = rawMode as SearchMode;

    // Semantic/hybrid call the embedding provider, so web pages must not be
    // able to trigger them with a blind navigation or `<img>` request.
    if ((mode === "semantic" || mode === "hybrid") && isForeignBrowserRequest(c)) {
      return problem(c, 403, "Forbidden",
        `mode=${mode} requires the X-LittleImp-Frontend header for browser requests`);
    }

    const { embeddingConfig } = resolveRuntimeSettings();

    // Semantic/hybrid require embedding config
    if ((mode === "semantic" || mode === "hybrid") && !embeddingConfig) {
      return problem(c, 422, "Unprocessable Entity",
        `mode=${mode} requires an embedding provider to be configured`);
    }

    let result;
    try {
      result = await repo.search({
        q,
        mode,
        domain: c.req.query("domain") ?? undefined,
        category_id: c.req.query("category_id") ?? undefined,
        category: c.req.query("category") ?? undefined,
        date_from: c.req.query("date_from") ?? undefined,
        date_to: c.req.query("date_to") ?? undefined,
        ...parsedFilters.filters,
        ...parsedSort.sort,
        limit,
        offset,
        embeddingConfig: embeddingConfig ?? undefined,
      });
    } catch (err) {
      // FTS5 MATCH syntax errors surface as SQLite exceptions
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("fts5") || msg.includes("MATCH") || msg.includes("syntax error")) {
        return problem(c, 400, "Invalid Query", "Search query contains invalid syntax");
      }
      throw err;
    }

    return c.json({
      data: result.items,
      pagination: {
        total: result.total,
        limit: result.limit,
        offset: result.offset,
        has_more: result.offset + result.items.length < result.total,
      },
      meta: { mode },
    });
  });

  return router;
}
