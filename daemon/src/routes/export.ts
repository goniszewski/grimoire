import { Context, Hono } from "hono";
import { Database } from "bun:sqlite";
import { BookmarkRepository, type FilterOptions } from "../db/bookmark-repository.js";
import { parseBookmarkRouteFilters } from "./bookmark-filter-query.js";

interface ExportDeps {
  db: Database;
}

const CSV_HEADERS = [
  "id",
  "url",
  "title",
  "summary",
  "tags",
  "category",
  "domain",
  "is_pinned",
  "read_later",
  "opened_count",
  "last_opened_at",
  "created_at",
  "is_archived",
  "read_at",
  "notes",
];

// Spreadsheet apps evaluate a cell that starts with one of these as a formula
// (CWE-1236). Titles come verbatim from bookmarked pages, so defang them.
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function escapeCSV(v: string | null | undefined): string {
  let s = (v ?? "").replace(/\r/g, " ");
  if (FORMULA_PREFIX.test(s)) {
    s = `'${s}`;
  }
  if (s.includes('"') || s.includes(",") || s.includes("\n") || s.startsWith("'")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildFilters(c: Context): FilterOptions | { error: string } {
  const parsedFilters = parseBookmarkRouteFilters((name) => c.req.query(name), (name) => c.req.queries(name));
  if (!parsedFilters.ok) {
    return { error: parsedFilters.detail };
  }

  return {
    domain: c.req.query("domain") ?? undefined,
    category_id: c.req.query("category_id") ?? undefined,
    category: c.req.query("category") ?? undefined,
    date_from: c.req.query("date_from") ?? undefined,
    date_to: c.req.query("date_to") ?? undefined,
    ...parsedFilters.filters,
  };
}

export function createExportRoute(deps: ExportDeps): Hono {
  const router = new Hono();
  const repo = new BookmarkRepository(deps.db);

  router.get("/export", (c) => {
    const format = c.req.query("format") ?? "json";
    if (format !== "json" && format !== "csv") {
      return c.json({ error: "format must be 'json' or 'csv'" }, 400);
    }

    const filters = buildFilters(c);
    if ("error" in filters) {
      return c.json({ error: filters.error }, 422);
    }

    const rows = repo.exportAll(filters);

    if (format === "json") {
      const filename = `bookmarks-${new Date().toISOString().slice(0, 10)}.json`;
      return new Response(JSON.stringify(rows, null, 2), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
        },
      });
    }

    // CSV
    const filename = `bookmarks-${new Date().toISOString().slice(0, 10)}.csv`;
    const lines: string[] = [CSV_HEADERS.join(",")];
    for (const r of rows) {
      lines.push(
        [
          escapeCSV(r.id),
          escapeCSV(r.url),
          escapeCSV(r.title),
          escapeCSV(r.summary),
          escapeCSV(r.tags.join(";")),
          escapeCSV(r.category),
          escapeCSV(r.domain),
          escapeCSV(String(r.is_pinned)),
          escapeCSV(String(r.read_later)),
          escapeCSV(String(r.opened_count)),
          escapeCSV(r.last_opened_at),
          escapeCSV(r.created_at),
          escapeCSV(String(r.is_archived)),
          escapeCSV(r.read_at),
          escapeCSV(r.notes),
        ].join(",")
      );
    }

    return new Response(lines.join("\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  });

  return router;
}
