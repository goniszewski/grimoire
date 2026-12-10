export type ReadStateFilter = "read" | "unread";
export const bookmarkSortKeys = [
  "created_at",
  "updated_at",
  "title",
  "domain",
  "opened_count",
  "last_opened_at",
] as const;
export const bookmarkSortDirections = ["asc", "desc"] as const;
export type BookmarkSortKey = (typeof bookmarkSortKeys)[number];
export type BookmarkSortDirection = (typeof bookmarkSortDirections)[number];

/** Upper bound on distinct tags per request (keeps SQL parameter count and query cost bounded). */
export const MAX_TAG_FILTERS = 25;

export type TagMatchMode = "all" | "any";

export interface BookmarkTagFilters {
  /** One tag name or several. Names match case-insensitively. */
  tag?: string | string[];
  /** `all` (default): bookmark must have every tag. `any`: at least one. */
  tag_match?: TagMatchMode;
}

export interface BookmarkParityFilters {
  read_state?: ReadStateFilter;
  is_pinned?: 0 | 1;
  opened_count_min?: number;
  opened_count_max?: number;
  last_opened_from?: string;
  last_opened_to?: string;
}

export interface BookmarkSortOptions {
  sort?: BookmarkSortKey;
  direction?: BookmarkSortDirection;
}

interface SortableBookmarkRow {
  id: string;
  url: string;
  domain: string;
  title: string | null;
  created_at: string;
  updated_at: string;
  opened_count: number;
  last_opened_at: string | null;
}

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

function isRealCalendarDate(year: string, month: string, day: string): boolean {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/**
 * Parse a date filter bound into the stored timestamp format so plain string
 * comparison against `YYYY-MM-DDTHH:MM:SSZ` columns is correct.
 *
 * - Date-only values (`YYYY-MM-DD`) are UTC days: lower bounds stay as the
 *   bare date, upper bounds become the last second of that day.
 * - Date-times must carry `Z` or a UTC offset (an offset-less local time is
 *   ambiguous) and are converted to that UTC instant, truncated to seconds.
 *
 * Returns null for anything that is not a strict ISO 8601 date or date-time.
 */
export function normalizeDateBound(value: string, bound: "lower" | "upper"): string | null {
  const trimmed = value.trim();
  const dateOnly = DATE_ONLY_PATTERN.exec(trimmed);
  if (dateOnly) {
    if (!isRealCalendarDate(dateOnly[1], dateOnly[2], dateOnly[3])) return null;
    return bound === "upper" ? `${trimmed}T23:59:59Z` : trimmed;
  }

  const dateTime = DATE_TIME_PATTERN.exec(trimmed);
  if (!dateTime) return null;
  if (!isRealCalendarDate(dateTime[1], dateTime[2], dateTime[3])) return null;
  if (Number(dateTime[4]) > 23 || Number(dateTime[5]) > 59 || Number(dateTime[6] ?? "0") > 59) return null;

  let offset = dateTime[7];
  if (/^[+-]\d{4}$/.test(offset)) offset = `${offset.slice(0, 3)}:${offset.slice(3)}`;
  const withoutOffset = trimmed.slice(0, trimmed.length - dateTime[7].length);
  const ms = Date.parse(`${withoutOffset}${offset.toUpperCase()}`);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Lower bound for a stored-timestamp comparison; unparseable input passes through unchanged. */
export function normalizeDateLowerBound(value: string): string {
  return normalizeDateBound(value, "lower") ?? value;
}

/** Upper bound for a stored-timestamp comparison; unparseable input passes through unchanged. */
export function normalizeDateUpperBound(value: string): string {
  return normalizeDateBound(value, "upper") ?? value;
}

/** Trim, drop empties, and de-duplicate (case-insensitively) a tag filter value. */
export function normalizeTagFilter(tag: string | string[] | undefined): string[] {
  const values = Array.isArray(tag) ? tag : tag === undefined ? [] : [tag];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Append a tag membership condition. With one tag this is the classic exact
 * tag filter; with several, `all` requires every tag and `any` at least one.
 * A tag that does not exist matches nothing (so it empties an `all` filter).
 */
export function appendTagFilterCondition(
  conditions: string[],
  params: (string | number)[],
  filters: BookmarkTagFilters,
  alias = "b"
): void {
  const tags = normalizeTagFilter(filters.tag);
  if (tags.length === 0) return;
  const placeholders = tags.map(() => "?").join(", ");
  const having = filters.tag_match === "any" ? "" : ` GROUP BY bt.bookmark_id HAVING COUNT(DISTINCT t.id) = ${tags.length}`;
  conditions.push(
    `${alias}.id IN (SELECT bt.bookmark_id FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id WHERE t.name COLLATE NOCASE IN (${placeholders})${having})`
  );
  params.push(...tags);
}

export function appendBookmarkParityFilterConditions(
  conditions: string[],
  params: (string | number)[],
  filters: BookmarkParityFilters,
  alias = "b"
): void {
  if (filters.read_state === "read") {
    conditions.push(`${alias}.read_at IS NOT NULL`);
  } else if (filters.read_state === "unread") {
    conditions.push(`${alias}.read_at IS NULL`);
  }

  if (filters.is_pinned !== undefined) {
    conditions.push(`${alias}.is_pinned = ?`);
    params.push(filters.is_pinned);
  }

  if (filters.opened_count_min !== undefined) {
    conditions.push(`${alias}.opened_count >= ?`);
    params.push(filters.opened_count_min);
  }

  if (filters.opened_count_max !== undefined) {
    conditions.push(`${alias}.opened_count <= ?`);
    params.push(filters.opened_count_max);
  }

  if (filters.last_opened_from) {
    conditions.push(`${alias}.last_opened_at >= ?`);
    params.push(normalizeDateLowerBound(filters.last_opened_from));
  }

  if (filters.last_opened_to) {
    conditions.push(`${alias}.last_opened_at <= ?`);
    params.push(normalizeDateUpperBound(filters.last_opened_to));
  }
}

export function isBookmarkSortKey(value: string): value is BookmarkSortKey {
  return (bookmarkSortKeys as readonly string[]).includes(value);
}

export function isBookmarkSortDirection(value: string): value is BookmarkSortDirection {
  return (bookmarkSortDirections as readonly string[]).includes(value);
}

export function buildBookmarkOrderBy(
  options: BookmarkSortOptions,
  fallback: string,
  alias = "b",
  extraTieBreakers: string[] = []
): string {
  const sort =
    typeof options.sort === "string" && isBookmarkSortKey(options.sort) ? options.sort : undefined;
  if (!sort) return fallback;

  const direction = options.direction === "asc" ? "ASC" : "DESC";
  const fallbackTieBreakers = [`${alias}.created_at DESC`, `${alias}.id ASC`];
  const withTieBreakers = (clauses: string[], includeCreatedFallback = true) =>
    [
      ...clauses,
      ...extraTieBreakers,
      ...(includeCreatedFallback ? fallbackTieBreakers : [`${alias}.id ASC`]),
    ].join(", ");

  switch (sort) {
    case "created_at":
      return withTieBreakers([`${alias}.created_at ${direction}`], false);
    case "updated_at":
      return withTieBreakers([`${alias}.updated_at ${direction}`]);
    case "title":
      return withTieBreakers([`LOWER(COALESCE(${alias}.title, ${alias}.url)) ${direction}`]);
    case "domain":
      return withTieBreakers([`LOWER(${alias}.domain) ${direction}`]);
    case "opened_count":
      return withTieBreakers([
        `${alias}.opened_count ${direction}`,
        `${alias}.last_opened_at IS NULL ASC`,
        `${alias}.last_opened_at DESC`,
      ]);
    case "last_opened_at":
      return withTieBreakers([
        `${alias}.last_opened_at IS NULL ASC`,
        `${alias}.last_opened_at ${direction}`,
      ]);
  }
}

export function compareBookmarksBySort(
  a: SortableBookmarkRow,
  b: SortableBookmarkRow,
  options: BookmarkSortOptions,
  extraTieBreaker?: (left: SortableBookmarkRow, right: SortableBookmarkRow) => number
): number {
  const sort =
    typeof options.sort === "string" && isBookmarkSortKey(options.sort) ? options.sort : undefined;
  if (!sort) return 0;

  const direction = options.direction === "asc" ? "asc" : "desc";
  const multiplier = direction === "asc" ? 1 : -1;
  const compareStrings = (left: string, right: string) =>
    left.localeCompare(right, undefined, { sensitivity: "base" }) * multiplier;
  const compareNullableDates = (
    left: string | null,
    right: string | null,
    dateMultiplier = multiplier
  ) => {
    if (left === null && right === null) return 0;
    if (left === null) return 1;
    if (right === null) return -1;
    return left.localeCompare(right) * dateMultiplier;
  };

  let primary = 0;
  switch (sort) {
    case "created_at":
      primary = a.created_at.localeCompare(b.created_at) * multiplier;
      break;
    case "updated_at":
      primary = a.updated_at.localeCompare(b.updated_at) * multiplier;
      break;
    case "title":
      primary = compareStrings(a.title ?? a.url, b.title ?? b.url);
      break;
    case "domain":
      primary = compareStrings(a.domain, b.domain);
      break;
    case "opened_count":
      primary = (a.opened_count - b.opened_count) * multiplier;
      if (primary === 0) primary = compareNullableDates(a.last_opened_at, b.last_opened_at, -1);
      break;
    case "last_opened_at":
      primary = compareNullableDates(a.last_opened_at, b.last_opened_at);
      break;
  }

  if (primary !== 0) return primary;
  const extra = extraTieBreaker?.(a, b) ?? 0;
  if (extra !== 0) return extra;
  if (sort !== "created_at") {
    const created = b.created_at.localeCompare(a.created_at);
    if (created !== 0) return created;
  }
  return a.id.localeCompare(b.id);
}

/** Matches bookmarks filed in a category or any of its subcategories. ID wins over name. */
export function appendCategoryFilterCondition(
  conditions: string[],
  params: (string | number)[],
  filters: { category_id?: string; category?: string }
): void {
  const value = filters.category_id || filters.category;
  if (!value) return;

  const root = filters.category_id
    ? "?"
    : "(SELECT id FROM categories WHERE name = ? COLLATE NOCASE LIMIT 1)";
  conditions.push(
    `b.category_id IN (
       WITH RECURSIVE subtree(id) AS (
         SELECT id FROM categories WHERE id = ${root}
         UNION
         SELECT c.id FROM categories c JOIN subtree s ON c.parent_id = s.id
       )
       SELECT id FROM subtree
     )`
  );
  params.push(value);
}
