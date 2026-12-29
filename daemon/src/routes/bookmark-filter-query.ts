import type { BookmarkParityFilters, BookmarkTagFilters, ReadStateFilter } from "../db/bookmark-filters.js";
import {
  isBookmarkSortDirection,
  isBookmarkSortKey,
  MAX_TAG_FILTERS,
  normalizeDateBound,
  normalizeTagFilter,
} from "../db/bookmark-filters.js";
import type { BookmarkSortDirection, BookmarkSortKey } from "../db/bookmark-filters.js";

export interface BookmarkRouteFilters extends BookmarkParityFilters, BookmarkTagFilters {
  read_later?: 0 | 1;
  /** Saved-date bounds, validated and normalised to stored UTC format. */
  date_from?: string;
  date_to?: string;
}

export interface BookmarkRouteSort {
  sort?: BookmarkSortKey;
  direction?: BookmarkSortDirection;
}

export type FilterParseResult =
  | { ok: true; filters: BookmarkRouteFilters }
  | { ok: false; detail: string };

export type SortParseResult =
  | { ok: true; sort: BookmarkRouteSort }
  | { ok: false; detail: string };

function parseBooleanFlagParam(val: string | null | undefined): 0 | 1 | undefined | "invalid" {
  if (val === undefined || val === null || val === "") return undefined;
  if (val === "true" || val === "1") return 1;
  if (val === "false" || val === "0") return 0;
  return "invalid";
}

function parseReadStateParam(val: string | null | undefined): ReadStateFilter | undefined | "invalid" {
  if (val === undefined || val === null || val === "") return undefined;
  if (val === "read" || val === "unread") return val;
  return "invalid";
}

function parseNonNegativeIntParam(
  val: string | null | undefined,
  name: string
): { ok: true; value?: number } | { ok: false; detail: string } {
  if (val === undefined || val === null || val === "") return { ok: true };
  if (!/^\d+$/.test(val)) {
    return { ok: false, detail: `\`${name}\` must be a non-negative integer` };
  }
  return { ok: true, value: Number.parseInt(val, 10) };
}

function parseDateParam(
  val: string | null | undefined,
  name: string,
  bound: "lower" | "upper"
): { ok: true; value?: string } | { ok: false; detail: string } {
  if (val === undefined || val === null || val === "") return { ok: true };
  const normalized = normalizeDateBound(val, bound);
  if (normalized === null) {
    return { ok: false, detail: `\`${name}\` must be an ISO 8601 date (YYYY-MM-DD) or date-time` };
  }
  return { ok: true, value: normalized };
}

export function parseBookmarkRouteFilters(
  query: (name: string) => string | undefined,
  queryAll?: (name: string) => string[] | undefined
): FilterParseResult {
  const rawTags = queryAll?.("tag") ?? (query("tag") !== undefined ? [query("tag") as string] : []);
  const tags = normalizeTagFilter(rawTags);
  if (tags.length > MAX_TAG_FILTERS) {
    return { ok: false, detail: `At most ${MAX_TAG_FILTERS} \`tag\` filters are allowed` };
  }
  const tagMatch = query("tag_match");
  if (tagMatch !== undefined && tagMatch !== "" && tagMatch !== "all" && tagMatch !== "any") {
    return { ok: false, detail: "`tag_match` must be all or any" };
  }

  const readLater = parseBooleanFlagParam(query("read_later"));
  if (readLater === "invalid") {
    return { ok: false, detail: "`read_later` must be true, false, 1, or 0" };
  }

  const isPinned = parseBooleanFlagParam(query("is_pinned"));
  if (isPinned === "invalid") {
    return { ok: false, detail: "`is_pinned` must be true, false, 1, or 0" };
  }

  const readState = parseReadStateParam(query("read_state"));
  if (readState === "invalid") {
    return { ok: false, detail: "`read_state` must be read or unread" };
  }

  const openedCountMin = parseNonNegativeIntParam(query("opened_count_min"), "opened_count_min");
  if (!openedCountMin.ok) return openedCountMin;

  const openedCountMax = parseNonNegativeIntParam(query("opened_count_max"), "opened_count_max");
  if (!openedCountMax.ok) return openedCountMax;

  if (
    openedCountMin.value !== undefined &&
    openedCountMax.value !== undefined &&
    openedCountMin.value > openedCountMax.value
  ) {
    return { ok: false, detail: "`opened_count_min` must be less than or equal to `opened_count_max`" };
  }

  const lastOpenedFrom = parseDateParam(query("last_opened_from"), "last_opened_from", "lower");
  if (!lastOpenedFrom.ok) return lastOpenedFrom;

  const lastOpenedTo = parseDateParam(query("last_opened_to"), "last_opened_to", "upper");
  if (!lastOpenedTo.ok) return lastOpenedTo;

  const dateFrom = parseDateParam(query("date_from"), "date_from", "lower");
  if (!dateFrom.ok) return dateFrom;

  const dateTo = parseDateParam(query("date_to"), "date_to", "upper");
  if (!dateTo.ok) return dateTo;

  return {
    ok: true,
    filters: {
      tag: tags.length === 0 ? undefined : tags.length === 1 ? tags[0] : tags,
      tag_match: tagMatch === "any" ? "any" : tagMatch === "all" ? "all" : undefined,
      read_later: readLater,
      read_state: readState,
      is_pinned: isPinned,
      opened_count_min: openedCountMin.value,
      opened_count_max: openedCountMax.value,
      last_opened_from: lastOpenedFrom.value,
      last_opened_to: lastOpenedTo.value,
      date_from: dateFrom.value,
      date_to: dateTo.value,
    },
  };
}

export function parseBookmarkRouteSort(
  query: (name: string) => string | undefined
): SortParseResult {
  const sort = query("sort");
  const direction = query("direction");

  if (sort !== undefined && sort !== "" && !isBookmarkSortKey(sort)) {
    return {
      ok: false,
      detail: "`sort` must be one of: created_at, updated_at, title, domain, opened_count, last_opened_at",
    };
  }

  if (direction !== undefined && direction !== "" && !isBookmarkSortDirection(direction)) {
    return { ok: false, detail: "`direction` must be asc or desc" };
  }

  if ((direction === "asc" || direction === "desc") && !sort) {
    return { ok: false, detail: "`direction` requires `sort`" };
  }

  return {
    ok: true,
    sort: {
      sort: sort && isBookmarkSortKey(sort) ? sort : undefined,
      direction: direction && isBookmarkSortDirection(direction) ? direction : undefined,
    },
  };
}
