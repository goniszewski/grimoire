import { useQuery, useMutation, useQueryClient, keepPreviousData, type QueryClient } from "@tanstack/react-query";
import { useMemo, useState, useCallback, useEffect, useRef } from "react";
import { toast } from "@/hooks/use-toast";
import {
  listBookmarks,
  searchBookmarks,
  getRelatedBookmarks,
  createBookmark,
  updateBookmark,
  deleteBookmark,
  restoreBookmark as apiRestoreBookmark,
  listCategories,
  listLibraryAggregates,
  listTags,
} from "@/lib/api";
import type {
  ApiBookmark,
  ApiBookmarkWithContent,
  ApiCategory,
  LibrarySortParams,
  LibraryAggregatesParams,
  LibraryParityFilterParams,
  TagMatch,
} from "@/lib/api";
import { bookmarkFavicon, normaliseBookmarkMediaSet, normaliseDaemonMediaUrl } from "@/lib/media-url";

export type SearchMode = "keyword" | "semantic" | "hybrid";

export type SortOption =
  | "relevance"
  | "newest"
  | "oldest"
  | "updated-newest"
  | "updated-oldest"
  | "title-az"
  | "title-za"
  | "domain-az"
  | "domain-za"
  | "most-opened"
  | "least-opened"
  | "last-opened-newest"
  | "last-opened-oldest";

export type ReadStateFilter = "all" | "read" | "unread";
export type PinnedFilter = "all" | "pinned" | "unpinned";
export type OpenActivityFilter = "all" | "unopened" | "opened" | "opened-2-plus";

export const LIBRARY_PAGE_SIZE_OPTIONS = [20, 50, 100] as const;
export const DEFAULT_LIBRARY_PAGE_SIZE = LIBRARY_PAGE_SIZE_OPTIONS[0];
export const LIBRARY_VIEW_PREFERENCES_KEY = "little-imp-library-view-preferences";

type DateRangeState = { from: Date | null; to: Date | null };

interface LibraryViewPreferences {
  searchMode: SearchMode;
  selectedCategory: string | null;
  selectedCategoryId: string | null;
  selectedTag: string | null;
  selectedDomain: string | null;
  readLaterOnly: boolean;
  readStateFilter: ReadStateFilter;
  pinnedFilter: PinnedFilter;
  openActivityFilter: OpenActivityFilter;
  lastOpenedRange: DateRangeState;
  dateRange: DateRangeState;
  sortBy: SortOption;
  pageSize: number;
}

type StoredLibraryViewPreferences = Omit<LibraryViewPreferences, "dateRange" | "lastOpenedRange"> & {
  dateRange: { from: string | null; to: string | null };
  lastOpenedRange: { from: string | null; to: string | null };
};

type PreferenceUpdateOptions = { persist?: boolean };

const SEARCH_MODE_OPTIONS: SearchMode[] = ["keyword", "semantic", "hybrid"];
const SORT_OPTIONS: SortOption[] = [
  "newest",
  "oldest",
  "updated-newest",
  "updated-oldest",
  "title-az",
  "title-za",
  "domain-az",
  "domain-za",
  "most-opened",
  "least-opened",
  "last-opened-newest",
  "last-opened-oldest",
];
const READ_STATE_OPTIONS: ReadStateFilter[] = ["all", "read", "unread"];
const PINNED_FILTER_OPTIONS: PinnedFilter[] = ["all", "pinned", "unpinned"];
const OPEN_ACTIVITY_OPTIONS: OpenActivityFilter[] = ["all", "unopened", "opened", "opened-2-plus"];

const DEFAULT_LIBRARY_VIEW_PREFERENCES: LibraryViewPreferences = {
  searchMode: "keyword",
  selectedCategory: null,
  selectedCategoryId: null,
  selectedTag: null,
  selectedDomain: null,
  readLaterOnly: false,
  readStateFilter: "all",
  pinnedFilter: "all",
  openActivityFilter: "all",
  lastOpenedRange: { from: null, to: null },
  dateRange: { from: null, to: null },
  sortBy: "newest",
  pageSize: DEFAULT_LIBRARY_PAGE_SIZE,
};

function getLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStringPreference(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseEnumPreference<T extends string>(value: unknown, allowed: T[], fallback: T): T {
  return typeof value === "string" && allowed.includes(value as T) ? value as T : fallback;
}

function parsePageSizePreference(value: unknown): number {
  return typeof value === "number" && LIBRARY_PAGE_SIZE_OPTIONS.includes(
    value as (typeof LIBRARY_PAGE_SIZE_OPTIONS)[number]
  )
    ? value
    : DEFAULT_LIBRARY_PAGE_SIZE;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Calendar day of a Date in the user's time zone, as YYYY-MM-DD. */
export function toLocalYmd(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Parses YYYY-MM-DD as local midnight (the shape the date picker produces); null when invalid. */
export function parseLocalYmd(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return toLocalYmd(parsed) === value ? parsed : null;
}

function toUtcInstant(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Start of the picked local day as a UTC instant (YYYY-MM-DDTHH:MM:SSZ), for date_from-style filters. */
export function localDayStartInstant(date: Date): string {
  return toUtcInstant(new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0));
}

/** Last second of the picked local day as a UTC instant, for date_to-style filters. */
export function localDayEndInstant(date: Date): string {
  return toUtcInstant(new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59));
}

function parseStoredDate(value: unknown): Date | null {
  return typeof value === "string" ? parseLocalYmd(value) : null;
}

function parseStoredDateRange(value: unknown): DateRangeState {
  if (!isRecord(value)) return { from: null, to: null };
  return {
    from: parseStoredDate(value.from),
    to: parseStoredDate(value.to),
  };
}

function serialiseDate(date: Date | null): string | null {
  return date ? toLocalYmd(date) : null;
}

function serialiseLibraryViewPreferences(preferences: LibraryViewPreferences): StoredLibraryViewPreferences {
  return {
    searchMode: preferences.searchMode,
    selectedCategory: preferences.selectedCategory,
    selectedCategoryId: preferences.selectedCategoryId,
    selectedTag: preferences.selectedTag,
    selectedDomain: preferences.selectedDomain,
    readLaterOnly: preferences.readLaterOnly,
    readStateFilter: preferences.readStateFilter,
    pinnedFilter: preferences.pinnedFilter,
    openActivityFilter: preferences.openActivityFilter,
    lastOpenedRange: {
      from: serialiseDate(preferences.lastOpenedRange.from),
      to: serialiseDate(preferences.lastOpenedRange.to),
    },
    dateRange: {
      from: serialiseDate(preferences.dateRange.from),
      to: serialiseDate(preferences.dateRange.to),
    },
    sortBy: preferences.sortBy,
    pageSize: preferences.pageSize,
  };
}

function areLibraryViewPreferencesDefault(preferences: LibraryViewPreferences): boolean {
  return JSON.stringify(serialiseLibraryViewPreferences(preferences)) ===
    JSON.stringify(serialiseLibraryViewPreferences(DEFAULT_LIBRARY_VIEW_PREFERENCES));
}

function parseLibraryViewPreferences(value: unknown): LibraryViewPreferences {
  if (!isRecord(value)) return DEFAULT_LIBRARY_VIEW_PREFERENCES;

  return {
    searchMode: parseEnumPreference(value.searchMode, SEARCH_MODE_OPTIONS, DEFAULT_LIBRARY_VIEW_PREFERENCES.searchMode),
    selectedCategory: parseStringPreference(value.selectedCategory),
    selectedCategoryId: parseStringPreference(value.selectedCategoryId),
    selectedTag: parseStringPreference(value.selectedTag),
    selectedDomain: parseStringPreference(value.selectedDomain),
    readLaterOnly: value.readLaterOnly === true,
    readStateFilter: parseEnumPreference(value.readStateFilter, READ_STATE_OPTIONS, DEFAULT_LIBRARY_VIEW_PREFERENCES.readStateFilter),
    pinnedFilter: parseEnumPreference(value.pinnedFilter, PINNED_FILTER_OPTIONS, DEFAULT_LIBRARY_VIEW_PREFERENCES.pinnedFilter),
    openActivityFilter: parseEnumPreference(value.openActivityFilter, OPEN_ACTIVITY_OPTIONS, DEFAULT_LIBRARY_VIEW_PREFERENCES.openActivityFilter),
    lastOpenedRange: parseStoredDateRange(value.lastOpenedRange),
    dateRange: parseStoredDateRange(value.dateRange),
    sortBy: parseEnumPreference(value.sortBy, SORT_OPTIONS, DEFAULT_LIBRARY_VIEW_PREFERENCES.sortBy),
    pageSize: parsePageSizePreference(value.pageSize),
  };
}

function loadLibraryViewPreferences(): LibraryViewPreferences {
  const storage = getLocalStorage();
  if (!storage) return DEFAULT_LIBRARY_VIEW_PREFERENCES;

  try {
    const stored = storage.getItem(LIBRARY_VIEW_PREFERENCES_KEY);
    return stored ? parseLibraryViewPreferences(JSON.parse(stored)) : DEFAULT_LIBRARY_VIEW_PREFERENCES;
  } catch {
    return DEFAULT_LIBRARY_VIEW_PREFERENCES;
  }
}

function persistLibraryViewPreferences(preferences: LibraryViewPreferences): void {
  const storage = getLocalStorage();
  if (!storage) return;

  if (areLibraryViewPreferencesDefault(preferences)) {
    storage.removeItem(LIBRARY_VIEW_PREFERENCES_KEY);
    return;
  }

  storage.setItem(LIBRARY_VIEW_PREFERENCES_KEY, JSON.stringify(serialiseLibraryViewPreferences(preferences)));
}

function clearLibraryViewPreferences(): void {
  getLocalStorage()?.removeItem(LIBRARY_VIEW_PREFERENCES_KEY);
}

// ─── Normalise API bookmark to a shape the UI components already understand ──

export interface UIBookmark {
  id: string;
  url: string;
  title: string;
  /** Raw title from API — null means pipeline hasn't set it yet */
  rawTitle: string | null;
  summary: string;
  domain: string;
  favicon: string;
  /** Cached preview image/screenshot URL (daemon media), or null when none */
  screenshot?: string | null;
  tags: string[];
  /** category name — resolved from category_id */
  category: string;
  status: ApiBookmark["status"];
  savedAt: string;
  updatedAt: string;
  // Keep original API fields for mutations
  category_id: string | null;
  is_pinned: 0 | 1;
  is_archived: 0 | 1;
  read_later: 0 | 1;
  read_at: string | null;
  opened_count: number;
  last_opened_at: string | null;
  notes: string | null;
  content?: ApiBookmarkWithContent["content"];
  media?: ApiBookmarkWithContent["media"];
}

export interface UICategory {
  id: string;
  name: string;
  count: number;
  parentId: string | null;
  depth: number;
  color?: string | null;
  icon?: string | null;
  description?: string | null;
  slug?: string | null;
  is_archived?: 0 | 1;
  is_public?: 0 | 1;
}

export interface UITagCount {
  tag: string;
  count: number;
}

export interface UIDomainCount {
  domain: string;
  count: number;
}

export interface LibraryPaginationState {
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

type BookmarkForUi = {
  id: ApiBookmark["id"];
  url: ApiBookmark["url"];
  title: ApiBookmark["title"];
  description: ApiBookmark["description"];
  domain: ApiBookmark["domain"];
  favicon_url: ApiBookmark["favicon_url"];
  screenshot_url?: ApiBookmark["screenshot_url"];
  tags: ApiBookmark["tags"];
  category_id: ApiBookmark["category_id"];
  status: ApiBookmark["status"];
  created_at: ApiBookmark["created_at"];
  updated_at: ApiBookmark["updated_at"];
  is_pinned: ApiBookmark["is_pinned"];
  is_archived: ApiBookmark["is_archived"];
  read_later: ApiBookmark["read_later"];
  read_at: ApiBookmark["read_at"];
  opened_count: ApiBookmark["opened_count"];
  last_opened_at: ApiBookmark["last_opened_at"];
  notes: ApiBookmark["notes"];
  content?: ApiBookmarkWithContent["content"];
  media?: ApiBookmarkWithContent["media"];
};

function toUIBookmark(bm: BookmarkForUi, categoryMap: Map<string, string>): UIBookmark {
  return {
    id: bm.id,
    url: bm.url,
    title: bm.title ?? bm.url,
    rawTitle: bm.title,
    summary: bm.description ?? "",
    domain: bm.domain,
    favicon: bookmarkFavicon(bm.favicon_url, bm.domain),
    screenshot: normaliseDaemonMediaUrl(bm.screenshot_url),
    tags: bm.tags,
    category: bm.category_id ? (categoryMap.get(bm.category_id) ?? "Uncategorized") : "Uncategorized",
    category_id: bm.category_id,
    status: bm.status,
    savedAt: bm.created_at,
    updatedAt: bm.updated_at,
    is_pinned: bm.is_pinned,
    is_archived: bm.is_archived,
    read_later: bm.read_later,
    read_at: bm.read_at,
    opened_count: bm.opened_count,
    last_opened_at: bm.last_opened_at,
    notes: bm.notes,
    content: bm.content,
    media: normaliseBookmarkMediaSet(bm.media),
  };
}

export interface AddBookmarkOptions {
  readLater?: boolean;
  notes?: string;
  title?: string;
  tags?: string[];
}

/** Maps a raw API bookmark to the UI shape (used to open a bookmark found outside the loaded list). */
export function apiBookmarkToUI(bm: ApiBookmark, categories: Array<{ id: string; name: string }>): UIBookmark {
  return toUIBookmark(bm, new Map(categories.map((c) => [c.id, c.name])));
}

function toUICategories(categories: ApiCategory[], depth = 0, counts?: Map<string, number>): UICategory[] {
  return categories.flatMap((category) => [
    {
      id: category.id,
      name: category.name,
      count: counts ? (counts.get(category.id) ?? 0) : category.bookmark_count,
      parentId: category.parent_id,
      depth,
      color: category.color,
      icon: category.icon,
      description: category.description,
      slug: category.slug,
      is_archived: category.is_archived,
      is_public: category.is_public,
    },
    ...toUICategories(category.children ?? [], depth + 1, counts),
  ]);
}

function toLibrarySortParams(sortBy: SortOption): LibrarySortParams {
  switch (sortBy) {
    case "relevance":
      return {};
    case "oldest":
      return { sort: "created_at", direction: "asc" };
    case "updated-newest":
      return { sort: "updated_at", direction: "desc" };
    case "updated-oldest":
      return { sort: "updated_at", direction: "asc" };
    case "title-az":
      return { sort: "title", direction: "asc" };
    case "title-za":
      return { sort: "title", direction: "desc" };
    case "domain-az":
      return { sort: "domain", direction: "asc" };
    case "domain-za":
      return { sort: "domain", direction: "desc" };
    case "most-opened":
      return { sort: "opened_count", direction: "desc" };
    case "least-opened":
      return { sort: "opened_count", direction: "asc" };
    case "last-opened-newest":
      return { sort: "last_opened_at", direction: "desc" };
    case "last-opened-oldest":
      return { sort: "last_opened_at", direction: "asc" };
    case "newest":
    default:
      return { sort: "created_at", direction: "desc" };
  }
}

// ─── Query keys ───────────────────────────────────────────────────────────────

/** Tag and domain rows the sidebar requests from GET /bookmarks/aggregates. */
export const SIDEBAR_AGGREGATE_LIST_LIMIT = 200;

export const bookmarkKeys = {
  all: ["bookmarks"] as const,
  lists: () => [...bookmarkKeys.all, "list"] as const,
  list: (filters: object) => [...bookmarkKeys.lists(), filters] as const,
  archive: ["bookmarks", "archive"] as const,
  trash: ["bookmarks", "trash"] as const,
  search: (q: string, filters: object) => ["search", q, filters] as const,
  categories: ["categories"] as const,
  tags: ["tags"] as const,
  // Under `all`, so anything that refreshes the library also refreshes the Domains page.
  domains: ["bookmarks", "domains"] as const,
  aggregates: (filters: object) => [...bookmarkKeys.all, "aggregates", filters] as const,
};

export const bookmarkDetailKey = (id: string | null) => ["bookmark-detail", id] as const;

/**
 * Refreshes every library view after a bookmark or tag change: lists, search, sidebar
 * aggregates, tags, categories, domains, archive and trash. Open detail views refetch
 * too. Use it from mutations that change membership, names or counts.
 */
export function invalidateLibrary(qc: QueryClient): void {
  qc.invalidateQueries({ queryKey: bookmarkKeys.all });
  qc.invalidateQueries({ queryKey: ["search"] });
  qc.invalidateQueries({ queryKey: bookmarkKeys.tags });
  qc.invalidateQueries({ queryKey: bookmarkKeys.categories });
  qc.invalidateQueries({ queryKey: bookmarkKeys.domains });
  qc.invalidateQueries({ queryKey: ["bookmark-detail"] });
  qc.invalidateQueries({ queryKey: ["revisit"] });
}

/** Sets the stored library domain filter, for pages that link into a filtered library. */
export function setStoredLibraryDomain(domain: string | null): void {
  persistLibraryViewPreferences({ ...loadLibraryViewPreferences(), selectedDomain: parseStringPreference(domain) });
}

/**
 * Rewrites (or clears, when `to` is null) a stored library tag filter after a tag
 * rename or delete, so the library does not reopen on a tag that no longer exists.
 */
export function replaceStoredLibraryTag(from: string, to: string | null): void {
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(LIBRARY_VIEW_PREFERENCES_KEY);
    if (!raw) return;
    const current = parseLibraryViewPreferences(JSON.parse(raw));
    if (current.selectedTag?.toLowerCase() !== from.trim().toLowerCase()) return;
    persistLibraryViewPreferences({ ...current, selectedTag: parseStringPreference(to) });
  } catch {
    // Unreadable preferences are ignored; loadLibraryViewPreferences falls back to defaults.
  }
}

type BookmarkPatch = {
  title?: string | null;
  category_id?: string | null;
  tags?: string[];
  is_pinned?: 0 | 1;
  read_later?: 0 | 1;
  is_archived?: 0 | 1;
  read_at?: string | null;
  notes?: string | null;
};

function revertPatchedFields<T extends ApiBookmark>(current: T, before: ApiBookmark, patch: BookmarkPatch): T {
  const reverted: T = { ...current };
  for (const key of Object.keys(patch) as Array<keyof BookmarkPatch>) {
    (reverted as Record<string, unknown>)[key] = before[key];
  }
  return reverted;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

// ─── Main hook ────────────────────────────────────────────────────────────────

export function useBookmarks() {
  const qc = useQueryClient();
  // In-flight updates per bookmark id; see updateBookmarkMutation.onSettled.
  const pendingUpdates = useRef(new Map<string, number>());
  // Open bulk batches (see runBatch). While > 0, per-item mutations skip the
  // library-wide invalidation and the batch refreshes once when it finishes.
  const batchDepth = useRef(0);

  // ─── UI filter state ───────────────────────────────────────────────────────
  const [libraryPreferences, setLibraryPreferences] = useState<LibraryViewPreferences>(loadLibraryViewPreferences);
  // Session-only extra tags (beyond the persisted primary tag) for multi-tag filtering.
  const [extraTags, setExtraTags] = useState<string[]>([]);
  const [tagMatch, setTagMatch] = useState<TagMatch>("all");
  const [selectedTagOverride, setSelectedTagOverride] = useState<string | null | undefined>(undefined);
  // Session-only Later filter from a ?later=1 link; never written to stored preferences.
  const [readLaterOverride, setReadLaterOverride] = useState<boolean | undefined>(undefined);
  const [searchQuery, setSearchQueryState] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [searchSortBy, setSearchSortBy] = useState<SortOption>("relevance");
  const [pageOffset, setPageOffset] = useState(0);
  const {
    searchMode,
    selectedCategory,
    selectedCategoryId,
    selectedTag: persistedSelectedTag,
    selectedDomain,
    readLaterOnly: persistedReadLaterOnly,
    readStateFilter,
    pinnedFilter,
    openActivityFilter,
    lastOpenedRange,
    dateRange,
    sortBy: librarySortBy,
    pageSize,
  } = libraryPreferences;
  const readLaterOnly = readLaterOverride ?? persistedReadLaterOnly;
  const sortBy = searchQuery.trim() ? searchSortBy : librarySortBy;
  const selectedTag = selectedTagOverride !== undefined ? selectedTagOverride : persistedSelectedTag;

  // The picker returns local days; send their local boundaries as UTC instants so the
  // daemon's UTC timestamps compare against the day the user actually picked.
  const dateFrom = dateRange.from ? localDayStartInstant(dateRange.from) : undefined;
  const dateTo = dateRange.to ? localDayEndInstant(dateRange.to) : undefined;
  const lastOpenedFrom = lastOpenedRange.from ? localDayStartInstant(lastOpenedRange.from) : undefined;
  const lastOpenedTo = lastOpenedRange.to ? localDayEndInstant(lastOpenedRange.to) : undefined;

  const updateLibraryPreferences = useCallback((
    updater: (current: LibraryViewPreferences) => LibraryViewPreferences,
    options: PreferenceUpdateOptions = {}
  ) => {
    setLibraryPreferences((current) => {
      const next = updater(current);
      if (options.persist !== false) persistLibraryViewPreferences(next);
      return next;
    });
  }, []);

  const resetPage = useCallback(() => {
    setPageOffset(0);
  }, []);

  const setSearchQuery = useCallback((query: string) => {
    setSearchQueryState(query);
    if (!query.trim()) setSearchSortBy("relevance");
    resetPage();
  }, [resetPage]);

  const setSearchMode = useCallback((mode: SearchMode) => {
    updateLibraryPreferences((current) => ({ ...current, searchMode: mode }));
    resetPage();
  }, [resetPage, updateLibraryPreferences]);

  const setSelectedTag = useCallback((tag: string | null, options?: PreferenceUpdateOptions) => {
    const nextTag = parseStringPreference(tag);
    setExtraTags([]);
    if (options?.persist === false) {
      setSelectedTagOverride(nextTag);
      resetPage();
      return;
    }

    setSelectedTagOverride(undefined);
    updateLibraryPreferences((current) => ({ ...current, selectedTag: nextTag }));
    resetPage();
  }, [resetPage, updateLibraryPreferences]);

  /** Add or remove a tag from the multi-tag selection (the primary tag is the first entry). */
  const toggleTag = useCallback((tag: string) => {
    const name = tag.trim();
    if (!name) return;
    if (!selectedTag) {
      setSelectedTag(name);
      return;
    }
    if (selectedTag === name) {
      const [next, ...rest] = extraTags;
      setSelectedTag(next ?? null);
      setExtraTags(rest);
      return;
    }
    setExtraTags((current) => (current.includes(name) ? current.filter((t) => t !== name) : [...current, name]));
    resetPage();
  }, [extraTags, resetPage, selectedTag, setSelectedTag]);

  const changeTagMatch = useCallback((match: TagMatch) => {
    setTagMatch(match);
    resetPage();
  }, [resetPage]);

  const setSelectedDomain = useCallback((domain: string | null) => {
    updateLibraryPreferences((current) => ({ ...current, selectedDomain: parseStringPreference(domain) }));
    resetPage();
  }, [resetPage, updateLibraryPreferences]);

  const setReadLaterOnly = useCallback((readLater: boolean, options?: PreferenceUpdateOptions) => {
    if (options?.persist === false) {
      setReadLaterOverride(readLater);
      resetPage();
      return;
    }
    setReadLaterOverride(undefined);
    updateLibraryPreferences((current) => ({ ...current, readLaterOnly: readLater }));
    resetPage();
  }, [resetPage, updateLibraryPreferences]);

  const setReadStateFilter = useCallback((readState: ReadStateFilter) => {
    updateLibraryPreferences((current) => ({ ...current, readStateFilter: readState }));
    resetPage();
  }, [resetPage, updateLibraryPreferences]);

  const setPinnedFilter = useCallback((pinned: PinnedFilter) => {
    updateLibraryPreferences((current) => ({ ...current, pinnedFilter: pinned }));
    resetPage();
  }, [resetPage, updateLibraryPreferences]);

  const setOpenActivityFilter = useCallback((activity: OpenActivityFilter) => {
    updateLibraryPreferences((current) => ({ ...current, openActivityFilter: activity }));
    resetPage();
  }, [resetPage, updateLibraryPreferences]);

  const setLastOpenedRange = useCallback((range: DateRangeState) => {
    updateLibraryPreferences((current) => ({ ...current, lastOpenedRange: range }));
    resetPage();
  }, [resetPage, updateLibraryPreferences]);

  const setDateRange = useCallback((range: DateRangeState) => {
    updateLibraryPreferences((current) => ({ ...current, dateRange: range }));
    resetPage();
  }, [resetPage, updateLibraryPreferences]);

  const setSortBy = useCallback((sort: SortOption) => {
    if (searchQuery.trim()) {
      setSearchSortBy(sort);
    } else if (sort !== "relevance") {
      updateLibraryPreferences((current) => ({ ...current, sortBy: sort }));
    }
    resetPage();
  }, [searchQuery, resetPage, updateLibraryPreferences]);

  const setPageSize = useCallback((nextPageSize: number) => {
    const safePageSize = LIBRARY_PAGE_SIZE_OPTIONS.includes(
      nextPageSize as (typeof LIBRARY_PAGE_SIZE_OPTIONS)[number]
    )
      ? nextPageSize
      : DEFAULT_LIBRARY_PAGE_SIZE;
    updateLibraryPreferences((current) => ({ ...current, pageSize: safePageSize }));
    resetPage();
  }, [resetPage, updateLibraryPreferences]);

  // Debounce search — 300ms per spec
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(searchQuery), 300);
    return () => clearTimeout(t);
  }, [searchQuery]);

  // ─── Categories ───────────────────────────────────────────────────────────
  const categoriesQuery = useQuery({
    queryKey: bookmarkKeys.categories,
    queryFn: async () => {
      const res = await listCategories();
      return res.data as unknown as ApiCategory[];
    },
    staleTime: 30_000,
  });

  const categoryMap = useMemo<Map<string, string>>(() => {
    const m = new Map<string, string>();
    function walk(cats: ApiCategory[]) {
      for (const c of cats) {
        m.set(c.id, c.name);
        if (c.children) walk(c.children);
      }
    }
    walk(categoriesQuery.data ?? []);
    return m;
  }, [categoriesQuery.data]);

  const selectCategory = useCallback((category: string | null, categoryId?: string | null) => {
    resetPage();
    updateLibraryPreferences((current) => {
      const selectedCategoryName = parseStringPreference(category);
      if (!selectedCategoryName) {
        return { ...current, selectedCategory: null, selectedCategoryId: null };
      }

      if (categoryId !== undefined) {
        return {
          ...current,
          selectedCategory: selectedCategoryName,
          selectedCategoryId: parseStringPreference(categoryId),
        };
      }

      for (const [id, name] of categoryMap) {
        if (name === selectedCategoryName) {
          return { ...current, selectedCategory: selectedCategoryName, selectedCategoryId: id };
        }
      }
      return { ...current, selectedCategory: selectedCategoryName, selectedCategoryId: null };
    });
  }, [categoryMap, resetPage, updateLibraryPreferences]);

  // ─── Bookmarks list (no search) ───────────────────────────────────────────
  const parityFilterParams = useMemo<LibraryParityFilterParams>(() => {
    const params: LibraryParityFilterParams = {};
    if (readStateFilter !== "all") params.read_state = readStateFilter;
    if (pinnedFilter === "pinned") params.is_pinned = true;
    if (pinnedFilter === "unpinned") params.is_pinned = false;
    if (openActivityFilter === "unopened") params.opened_count_max = 0;
    if (openActivityFilter === "opened") params.opened_count_min = 1;
    if (openActivityFilter === "opened-2-plus") params.opened_count_min = 2;
    if (lastOpenedFrom) params.last_opened_from = lastOpenedFrom;
    if (lastOpenedTo) params.last_opened_to = lastOpenedTo;
    return params;
  }, [readStateFilter, pinnedFilter, openActivityFilter, lastOpenedFrom, lastOpenedTo]);

  const selectedTags = useMemo(
    () => (selectedTag ? [selectedTag, ...extraTags.filter((t) => t !== selectedTag)] : []),
    [selectedTag, extraTags]
  );
  const tagFilterParam = useMemo<{ tag?: string | string[]; tag_match?: TagMatch }>(
    () => ({
      tag: selectedTags.length > 1 ? selectedTags : (selectedTag ?? undefined),
      tag_match: selectedTags.length > 1 ? tagMatch : undefined,
    }),
    [selectedTags, selectedTag, tagMatch]
  );

  // The sidebar shows the top tags/domains; the Tags and Domains pages read full lists.
  const aggregateParams = useMemo<LibraryAggregatesParams>(() => ({ list_limit: SIDEBAR_AGGREGATE_LIST_LIMIT }), []);

  const aggregatesQuery = useQuery({
    queryKey: bookmarkKeys.aggregates(aggregateParams),
    queryFn: () => listLibraryAggregates(aggregateParams),
    staleTime: 30_000,
  });

  const listParams = useMemo(() => ({
    limit: pageSize,
    offset: pageOffset,
    ...tagFilterParam,
    domain: selectedDomain ?? undefined,
    category_id: selectedCategoryId ?? undefined,
    category: selectedCategoryId ? undefined : (selectedCategory ?? undefined),
    date_from: dateFrom,
    date_to: dateTo,
    read_later: readLaterOnly ? true : undefined,
    ...parityFilterParams,
    ...toLibrarySortParams(librarySortBy),
  }), [pageSize, pageOffset, tagFilterParam, selectedDomain, selectedCategoryId, selectedCategory, dateFrom, dateTo, readLaterOnly, parityFilterParams, librarySortBy]);

  const bookmarksQuery = useQuery({
    queryKey: bookmarkKeys.list(listParams),
    queryFn: () => listBookmarks(listParams),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    enabled: !debouncedQuery.trim(),
  });

  // ─── Search results ───────────────────────────────────────────────────────
  const searchParams = useMemo(() => ({
    q: debouncedQuery,
    mode: searchMode,
    ...tagFilterParam,
    domain: selectedDomain ?? undefined,
    category_id: selectedCategoryId ?? undefined,
    category: selectedCategoryId ? undefined : (selectedCategory ?? undefined),
    date_from: dateFrom,
    date_to: dateTo,
    read_later: readLaterOnly ? true : undefined,
    ...parityFilterParams,
    limit: pageSize,
    offset: pageOffset,
    ...toLibrarySortParams(searchSortBy),
  }), [debouncedQuery, searchMode, tagFilterParam, selectedDomain, selectedCategoryId, selectedCategory, dateFrom, dateTo, readLaterOnly, parityFilterParams, pageSize, pageOffset, searchSortBy]);

  const searchQuery_ = useQuery({
    queryKey: bookmarkKeys.search(debouncedQuery, searchParams),
    queryFn: () => searchBookmarks(searchParams),
    placeholderData: keepPreviousData,
    staleTime: 5_000,
    enabled: !!debouncedQuery.trim(),
  });

  // ─── Resolved bookmark list ───────────────────────────────────────────────
  const rawBookmarks = useMemo<BookmarkForUi[]>(() => {
    if (debouncedQuery.trim()) return (searchQuery_.data?.data ?? []) as BookmarkForUi[];
    return (bookmarksQuery.data?.data ?? []) as BookmarkForUi[];
  }, [debouncedQuery, searchQuery_.data, bookmarksQuery.data]);

  const bookmarks = useMemo<UIBookmark[]>(
    () => rawBookmarks.map((b) => toUIBookmark(b, categoryMap)),
    [rawBookmarks, categoryMap]
  );

  // The daemon sorts before pagination; keep the received page order intact.
  const filteredBookmarks = bookmarks;

  const activePagination: LibraryPaginationState = useMemo(() => {
    const response = debouncedQuery.trim() ? searchQuery_.data : bookmarksQuery.data;
    return response?.pagination ?? {
      total: 0,
      limit: pageSize,
      offset: pageOffset,
      has_more: false,
    };
  }, [debouncedQuery, searchQuery_.data, bookmarksQuery.data, pageSize, pageOffset]);

  const totalPages = Math.max(1, Math.ceil(activePagination.total / pageSize));
  const currentPage = Math.min(totalPages, Math.floor(pageOffset / pageSize) + 1);
  const pageStart = activePagination.total === 0 ? 0 : activePagination.offset + 1;
  const pageEnd = activePagination.total === 0
    ? 0
    : Math.min(activePagination.offset + filteredBookmarks.length, activePagination.total);
  const canGoPreviousPage = pageOffset > 0;
  const canGoNextPage = activePagination.has_more;
  const isFetchingPage = debouncedQuery.trim() ? searchQuery_.isFetching : bookmarksQuery.isFetching;

  const activeQueryFailed = debouncedQuery.trim()
    ? searchQuery_.isError || !searchQuery_.data
    : bookmarksQuery.isError || !bookmarksQuery.data;

  useEffect(() => {
    if (isFetchingPage) return;
    // A failed page has no pagination; jumping to page 1 would hide the error.
    if (activeQueryFailed) return;

    if (activePagination.total === 0) {
      if (pageOffset !== 0) setPageOffset(0);
      return;
    }

    if (pageOffset >= activePagination.total) {
      const lastValidOffset = Math.floor((activePagination.total - 1) / pageSize) * pageSize;
      setPageOffset(lastValidOffset);
    }
  }, [activePagination.total, activeQueryFailed, isFetchingPage, pageOffset, pageSize]);

  const goToPreviousPage = useCallback(() => {
    setPageOffset((currentOffset) => Math.max(0, currentOffset - pageSize));
  }, [pageSize]);

  const goToNextPage = useCallback(() => {
    setPageOffset((currentOffset) => currentOffset + pageSize);
  }, [pageSize]);

  const pageSelectionKey = useMemo(() => JSON.stringify({
    q: searchQuery.trim(),
    mode: searchMode,
    tag: selectedTag,
    extraTags,
    tagMatch,
    domain: selectedDomain,
    category: selectedCategory,
    categoryId: selectedCategoryId,
    dateFrom,
    dateTo,
    readLaterOnly,
    readStateFilter,
    pinnedFilter,
    openActivityFilter,
    lastOpenedFrom,
    lastOpenedTo,
    sortBy,
    pageSize,
    pageOffset,
  }), [
    searchQuery,
    searchMode,
    selectedTag,
    extraTags,
    tagMatch,
    selectedDomain,
    selectedCategory,
    selectedCategoryId,
    dateFrom,
    dateTo,
    readLaterOnly,
    readStateFilter,
    pinnedFilter,
    openActivityFilter,
    lastOpenedFrom,
    lastOpenedTo,
    sortBy,
    pageSize,
    pageOffset,
  ]);

  const recentBookmarks = useMemo<UIBookmark[]>(
    () => [...bookmarks].sort((a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime()).slice(0, 5),
    [bookmarks]
  );

  // ─── Sidebar aggregates ───────────────────────────────────────────────────
  const aggregateCategoryCounts = useMemo(() => {
    if (!aggregatesQuery.data) return undefined;
    const counts = new Map<string, number>();
    for (const category of aggregatesQuery.data?.data.categories ?? []) {
      counts.set(category.id, category.count);
    }
    return counts;
  }, [aggregatesQuery.data]);

  const categories = useMemo<UICategory[]>(
    () => toUICategories(categoriesQuery.data ?? [], 0, aggregateCategoryCounts),
    [categoriesQuery.data, aggregateCategoryCounts]
  );

  const tags = useMemo<UITagCount[]>(() => {
    return (aggregatesQuery.data?.data.tags ?? [])
      .map((tag) => ({ tag: tag.name, count: tag.count }))
      .sort((a, b) => b.count - a.count);
  }, [aggregatesQuery.data]);

  const domains = useMemo<UIDomainCount[]>(() => {
    const result: UIDomainCount[] = [];
    for (const d of aggregatesQuery.data?.data.domains ?? []) {
      result.push({ domain: d.domain, count: d.count });
    }
    return result;
  }, [aggregatesQuery.data]);

  // Drop a stored tag or category filter whose target was renamed, merged or deleted,
  // so the library does not stay on an empty result with a dead chip. Checked against
  // the full tag list (not the active-library aggregates, which omit unused tags).
  const allTagsQuery = useQuery({
    queryKey: bookmarkKeys.tags,
    queryFn: async () => (await listTags()).data,
    staleTime: 30_000,
    enabled: !!persistedSelectedTag,
  });
  const allTagsSettled = allTagsQuery.isSuccess && !allTagsQuery.isFetching && Array.isArray(allTagsQuery.data);
  const refetchAllTags = allTagsQuery.refetch;
  // The cached tag list can predate the selection (a tag created a moment ago), so a
  // missing tag is confirmed against one fresh fetch before the filter is cleared.
  const tagRecheckInFlight = useRef<string | null>(null);
  const latestTagSelection = useRef({ persistedSelectedTag, selectedTagOverride });
  latestTagSelection.current = { persistedSelectedTag, selectedTagOverride };
  useEffect(() => {
    if (!allTagsSettled || selectedTagOverride !== undefined || !persistedSelectedTag) return;
    const missing = (list: { name: string }[] | undefined): boolean => {
      const wanted = persistedSelectedTag.toLowerCase();
      return Array.isArray(list) && !list.some((tag) => tag.name.toLowerCase() === wanted);
    };
    if (!missing(allTagsQuery.data) || tagRecheckInFlight.current === persistedSelectedTag) return;
    const tagName = persistedSelectedTag;
    tagRecheckInFlight.current = tagName;
    void refetchAllTags().then((fresh) => {
      if (tagRecheckInFlight.current === tagName) tagRecheckInFlight.current = null;
      if (fresh.isError || !missing(fresh.data)) return;
      // The user may have picked another tag while the list was loading.
      const latest = latestTagSelection.current;
      if (latest.selectedTagOverride !== undefined || latest.persistedSelectedTag !== tagName) return;
      setExtraTags([]);
      updateLibraryPreferences((current) => (current.selectedTag === tagName ? { ...current, selectedTag: null } : current));
      resetPage();
    });
  }, [allTagsSettled, allTagsQuery.data, persistedSelectedTag, selectedTagOverride, refetchAllTags, resetPage, updateLibraryPreferences]);

  const categoriesSettled = categoriesQuery.isSuccess && !categoriesQuery.isFetching;
  useEffect(() => {
    if (!categoriesSettled || !selectedCategoryId || categoryMap.has(selectedCategoryId)) return;
    updateLibraryPreferences((current) => ({ ...current, selectedCategory: null, selectedCategoryId: null }));
    resetPage();
  }, [categoriesSettled, categoryMap, selectedCategoryId, resetPage, updateLibraryPreferences]);

  // ─── Mutations ────────────────────────────────────────────────────────────

  const addBookmarkMutation = useMutation({
    mutationFn: async ({ url, readLater, notes, title, tags }: AddBookmarkOptions & { url: string }) => {
      const created = await createBookmark(url, title || undefined, {
        read_later: readLater ? 1 : 0,
        ...(notes ? { notes } : {}),
      });
      if (tags && tags.length > 0 && created?.data?.id) {
        // The create endpoint takes no tags; apply them right after. A tag failure must not fail the save.
        try {
          // Merge with tags already on the bookmark: the create endpoint is idempotent and may have
          // returned an existing bookmark, whose tags must not be replaced.
          const existingTags = Array.isArray(created.data.tags) ? created.data.tags : [];
          await updateBookmark(created.data.id, { tags: [...new Set([...existingTags, ...tags])] });
        } catch {
          // Bookmark is saved; tags can be added from its detail view.
        }
      }
      return created;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["revisit"] });
      qc.invalidateQueries({ queryKey: bookmarkKeys.lists() });
      qc.invalidateQueries({ queryKey: ["search"] });
      qc.invalidateQueries({ queryKey: bookmarkKeys.trash });
      qc.invalidateQueries({ queryKey: [...bookmarkKeys.all, "aggregates"] });
      // The Domains page reads GET /domains, which the aggregates key does not cover.
      qc.invalidateQueries({ queryKey: bookmarkKeys.domains });
      // Tags applied on save may be new; the full tag list backs the stale-filter check.
      qc.invalidateQueries({ queryKey: bookmarkKeys.tags });
    },
  });

  const deleteBookmarkMutation = useMutation({
    mutationFn: (id: string) => deleteBookmark(id),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: bookmarkKeys.lists() });
      const snapshot = bookmarks.find((b) => b.id === id);
      return { snapshot };
    },
    onError: (_err, _id, ctx) => {
      void ctx;
    },
    onSettled: () => {
      if (batchDepth.current === 0) invalidateLibrary(qc);
    },
  });

  const updateBookmarkMutation = useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      patch: BookmarkPatch;
    }) => updateBookmark(id, patch),
    onMutate: async ({ id, patch }) => {
      pendingUpdates.current.set(id, (pendingUpdates.current.get(id) ?? 0) + 1);
      await Promise.all([
        qc.cancelQueries({ queryKey: bookmarkKeys.lists() }),
        qc.cancelQueries({ queryKey: ["search"] }),
        qc.cancelQueries({ queryKey: bookmarkDetailKey(id) }),
      ]);

      const listSnapshots = qc.getQueriesData<{ data: ApiBookmark[] }>({ queryKey: bookmarkKeys.lists() });
      const searchSnapshots = qc.getQueriesData<{ data: ApiBookmark[] }>({ queryKey: ["search"] });
      const detailSnapshot = qc.getQueryData<{ data: ApiBookmark }>(bookmarkDetailKey(id));
      const updatedAt = new Date().toISOString();

      const applyPatch = (old: { data: ApiBookmark[] } | undefined) => {
        if (!old) return old;
        return {
          ...old,
          data: old.data.map((bookmark) =>
            bookmark.id === id ? { ...bookmark, ...patch, updated_at: updatedAt } : bookmark
          ),
        };
      };

      for (const [key, value] of [...listSnapshots, ...searchSnapshots]) {
        qc.setQueryData(key, applyPatch(value));
      }
      // The open detail view reads this key, so the next edit builds on this one.
      if (detailSnapshot?.data) {
        qc.setQueryData(bookmarkDetailKey(id), {
          ...detailSnapshot,
          data: { ...detailSnapshot.data, ...patch, updated_at: updatedAt },
        });
      }

      return { listSnapshots, searchSnapshots, detailSnapshot };
    },
    onError: (_error, { id, patch }, context) => {
      // Revert only the fields this mutation patched on this bookmark, so a late
      // failure does not undo other mutations that succeeded in the meantime.
      const revert = (current: { data: ApiBookmark[] } | undefined, snapshot: { data: ApiBookmark[] } | undefined) => {
        const before = snapshot?.data?.find((bookmark) => bookmark.id === id);
        if (!current || !before) return current;
        return {
          ...current,
          data: current.data.map((bookmark) => (bookmark.id === id ? revertPatchedFields(bookmark, before, patch) : bookmark)),
        };
      };
      for (const [key, value] of [...(context?.listSnapshots ?? []), ...(context?.searchSnapshots ?? [])]) {
        qc.setQueryData<{ data: ApiBookmark[] }>(key, (current) => revert(current, value));
      }
      const detailBefore = context?.detailSnapshot?.data;
      if (detailBefore) {
        qc.setQueryData<{ data: ApiBookmark }>(bookmarkDetailKey(id), (current) =>
          current?.data ? { ...current, data: revertPatchedFields(current.data, detailBefore, patch) } : current
        );
      }
    },
    onSettled: (_data, _error, { id }) => {
      const remaining = (pendingUpdates.current.get(id) ?? 1) - 1;
      if (remaining > 0) pendingUpdates.current.set(id, remaining);
      else pendingUpdates.current.delete(id);
      // While another edit of this bookmark is in flight, a refetch would return the
      // older server state and overwrite that edit's optimistic patch.
      if (remaining <= 0) qc.invalidateQueries({ queryKey: bookmarkDetailKey(id) });
      // Inside a bulk batch, runBatch refreshes everything once at the end.
      if (batchDepth.current > 0) return;
      // Refetch in onSettled (not only on success) so a rollback never sticks.
      qc.invalidateQueries({ queryKey: ["revisit"] });
      qc.invalidateQueries({ queryKey: bookmarkKeys.lists() });
      qc.invalidateQueries({ queryKey: ["search"] });
      qc.invalidateQueries({ queryKey: bookmarkKeys.archive });
      qc.invalidateQueries({ queryKey: bookmarkKeys.categories });
      qc.invalidateQueries({ queryKey: bookmarkKeys.tags });
      qc.invalidateQueries({ queryKey: bookmarkKeys.domains });
      qc.invalidateQueries({ queryKey: [...bookmarkKeys.all, "aggregates"] });
    },
  });

  // ─── Public API matching use-bookmark-store interface ─────────────────────

  const { mutate: updateMutate, mutateAsync: updateMutateAsync } = updateBookmarkMutation;
  const { mutateAsync: addMutateAsync } = addBookmarkMutation;
  const { mutateAsync: deleteMutateAsync } = deleteBookmarkMutation;

  const addBookmark = useCallback(async (url: string, options?: AddBookmarkOptions) => {
    await addMutateAsync({ url, ...options });
  }, [addMutateAsync]);

  const deleteBookmarkFn = useCallback(async (id: string) => {
    const deleted = bookmarks.find((b) => b.id === id);
    await deleteMutateAsync(id);
    return deleted;
  }, [bookmarks, deleteMutateAsync]);

  /**
   * Runs a bulk operation (for example Promise.allSettled over many deletes or
   * updates) and refreshes lists, search and sidebar aggregates once when it ends,
   * instead of once per item.
   */
  const runBatch = useCallback(async <T,>(work: () => Promise<T>): Promise<T> => {
    batchDepth.current += 1;
    try {
      return await work();
    } finally {
      batchDepth.current -= 1;
      if (batchDepth.current === 0) invalidateLibrary(qc);
    }
  }, [qc]);

  const restoreBookmark = useCallback(async (id: string) => {
    try {
      await apiRestoreBookmark(id);
    } finally {
      if (batchDepth.current === 0) invalidateLibrary(qc);
    }
  }, [qc]);

  const updateBookmarkTags = useCallback((id: string, tags: string[]) => {
    updateMutate({ id, patch: { tags } }, {
      onError: (error) => {
        toast({ title: "Could not update tags", description: errorMessage(error), variant: "destructive" });
      },
    });
  }, [updateMutate]);

  /** Moves a bookmark to a category id (null = Uncategorized). Rejects on failure, without a toast. */
  const setBookmarkCategory = useCallback(async (id: string, categoryId: string | null): Promise<void> => {
    await updateMutateAsync({ id, patch: { category_id: categoryId } });
  }, [updateMutateAsync]);

  /**
   * Resolves a category id or typed name (exact, then case-insensitive; empty or
   * "Uncategorized" clears it) and saves it. Shows a toast when the name cannot be
   * resolved or the save fails. Resolves to whether the change was saved.
   */
  const updateBookmarkCategory = useCallback(async (id: string, categoryIdOrName: string): Promise<boolean> => {
    const input = categoryIdOrName.trim();
    let categoryId: string | null;
    if (categoryMap.has(input)) {
      categoryId = input;
    } else if (!input || input.toLowerCase() === "uncategorized") {
      categoryId = null;
    } else {
      const entries = [...categoryMap.entries()];
      let matches = entries.filter(([, name]) => name === input);
      if (matches.length === 0) {
        const lower = input.toLowerCase();
        matches = entries.filter(([, name]) => name.toLowerCase() === lower);
      }
      if (matches.length !== 1) {
        toast({
          title: matches.length === 0 ? "Category not found" : "Category name is ambiguous",
          description: matches.length === 0
            ? `No category is named "${input}". Create it first, then move the bookmark.`
            : `${matches.length} categories are named "${input}". Move the bookmark from the library's Move to… menu instead.`,
          variant: "destructive",
        });
        return false;
      }
      categoryId = matches[0][0];
    }
    try {
      await updateMutateAsync({ id, patch: { category_id: categoryId } });
      return true;
    } catch (error) {
      toast({ title: "Could not change category", description: errorMessage(error), variant: "destructive" });
      return false;
    }
  }, [updateMutateAsync, categoryMap]);

  const updateBookmarkField = useCallback(async (id: string, field: "title" | "url" | "summary", value: string): Promise<void> => {
    if (field === "title") {
      await updateMutateAsync({ id, patch: { title: value } });
    }
    // url and summary changes are not directly supported by PUT /bookmarks/:id
    // (url changes would require re-ingestion; summary is from content extraction)
  }, [updateMutateAsync]);

  const importBookmarks = useCallback(() => {
    // Import is handled via the ImportDialog which calls importBookmarksFile directly
    // After import completes, refresh the library and aggregate views.
    qc.invalidateQueries({ queryKey: bookmarkKeys.lists() });
    qc.invalidateQueries({ queryKey: bookmarkKeys.categories });
    qc.invalidateQueries({ queryKey: bookmarkKeys.tags });
    qc.invalidateQueries({ queryKey: bookmarkKeys.domains });
    qc.invalidateQueries({ queryKey: [...bookmarkKeys.all, "aggregates"] });
  }, [qc]);

  const pinBookmark = useCallback((id: string, callbacks?: { onSuccess?: () => void; onError?: () => void }) => {
    updateMutate({ id, patch: { is_pinned: 1 } }, callbacks);
  }, [updateMutate]);

  const unpinBookmark = useCallback((id: string, callbacks?: { onSuccess?: () => void; onError?: () => void }) => {
    updateMutate({ id, patch: { is_pinned: 0 } }, callbacks);
  }, [updateMutate]);

  const markReadLater = useCallback((id: string, callbacks?: { onSuccess?: () => void; onError?: () => void }) => {
    updateMutate({ id, patch: { read_later: 1 } }, callbacks);
  }, [updateMutate]);

  const clearReadLater = useCallback((id: string, callbacks?: { onSuccess?: () => void; onError?: () => void }) => {
    updateMutate({ id, patch: { read_later: 0 } }, callbacks);
  }, [updateMutate]);

  const setReadLater = useCallback(async (id: string, readLater: boolean) => {
    await updateMutateAsync({ id, patch: { read_later: readLater ? 1 : 0 } });
  }, [updateMutateAsync]);

  const archiveBookmark = useCallback((id: string, callbacks?: { onSuccess?: () => void; onError?: () => void }) => {
    updateMutate({ id, patch: { is_archived: 1 } }, callbacks);
  }, [updateMutate]);

  const unarchiveBookmark = useCallback((id: string, callbacks?: { onSuccess?: () => void; onError?: () => void }) => {
    updateMutate({ id, patch: { is_archived: 0 } }, callbacks);
  }, [updateMutate]);

  const markAsRead = useCallback((id: string, callbacks?: { onSuccess?: () => void; onError?: () => void }) => {
    updateMutate({ id, patch: { read_at: new Date().toISOString() } }, callbacks);
  }, [updateMutate]);

  const markAsUnread = useCallback((id: string, callbacks?: { onSuccess?: () => void; onError?: () => void }) => {
    updateMutate({ id, patch: { read_at: null } }, callbacks);
  }, [updateMutate]);

  const updateBookmarkNotes = useCallback(async (id: string, notes: string | null): Promise<void> => {
    await updateMutateAsync({ id, patch: { notes } });
  }, [updateMutateAsync]);

  const resetLibraryPreferences = useCallback(() => {
    setSearchSortBy("relevance");
    setReadLaterOverride(undefined);
    clearLibraryViewPreferences();
    setLibraryPreferences(DEFAULT_LIBRARY_VIEW_PREFERENCES);
    resetPage();
  }, [resetPage]);

  const hasCustomLibraryPreferences = useMemo(
    () => !areLibraryViewPreferencesDefault(libraryPreferences),
    [libraryPreferences]
  );

  const isLoading = bookmarksQuery.isLoading || searchQuery_.isLoading;
  const isError = bookmarksQuery.isError || searchQuery_.isError;

  return {
    bookmarks,
    filteredBookmarks,
    recentBookmarks,
    pagination: activePagination,
    pageSize,
    setPageSize,
    currentPage,
    totalPages,
    pageStart,
    pageEnd,
    canGoPreviousPage,
    canGoNextPage,
    goToPreviousPage,
    goToNextPage,
    isFetchingPage,
    pageSelectionKey,
    libraryParityFilterParams: parityFilterParams,
    /** Saved-date bounds as sent to the daemon (UTC instants of the picked local days). */
    dateFilterParams: { date_from: dateFrom, date_to: dateTo },
    /** The search text the current results were fetched for (debounced). */
    debouncedSearchQuery: debouncedQuery,
    hasCustomLibraryPreferences,
    resetLibraryPreferences,
    categories,
    categoriesLoading: categoriesQuery.isLoading,
    categoriesError: categoriesQuery.isError,
    tags,
    /** Uncapped tag count; the aggregates list carries only the top tags. */
    tagsTotal: aggregatesQuery.data?.data.tags_total ?? tags.length,
    domains,
    /** Uncapped domain count; the aggregates list carries only the top domains. */
    domainsTotal: aggregatesQuery.data?.data.domains_total ?? domains.length,
    searchQuery,
    setSearchQuery,
    searchMode,
    setSearchMode,
    selectedCategory,
    selectedCategoryId,
    setSelectedCategory: selectCategory,
    selectedTag,
    setSelectedTag,
    selectedTags,
    toggleTag,
    tagMatch,
    setTagMatch: changeTagMatch,
    tagFilterParam,
    selectedDomain,
    setSelectedDomain,
    readLaterOnly,
    setReadLaterOnly,
    readStateFilter,
    setReadStateFilter,
    pinnedFilter,
    setPinnedFilter,
    openActivityFilter,
    setOpenActivityFilter,
    lastOpenedRange,
    setLastOpenedRange,
    dateRange,
    setDateRange,
    sortBy,
    setSortBy,
    addBookmark,
    deleteBookmark: deleteBookmarkFn,
    restoreBookmark,
    runBatch,
    updateBookmarkTags,
    updateBookmarkCategory,
    setBookmarkCategory,
    updateBookmarkField,
    importBookmarks,
    pinBookmark,
    unpinBookmark,
    markReadLater,
    clearReadLater,
    setReadLater,
    archiveBookmark,
    unarchiveBookmark,
    markAsRead,
    markAsUnread,
    updateBookmarkNotes,
    isLoading,
    isError,
  };
}

// ─── Related bookmarks hook ────────────────────────────────────────────────────

export function useRelatedBookmarks(bookmarkId: string | null | undefined) {
  const categoriesQuery = useQuery({
    queryKey: bookmarkKeys.categories,
    queryFn: async () => {
      const res = await listCategories();
      return res.data as unknown as ApiCategory[];
    },
    staleTime: 30_000,
  });

  const categoryMap = useMemo<Map<string, string>>(() => {
    const m = new Map<string, string>();
    function walk(cats: ApiCategory[]) {
      for (const c of cats) {
        m.set(c.id, c.name);
        if (c.children) walk(c.children);
      }
    }
    walk(categoriesQuery.data ?? []);
    return m;
  }, [categoriesQuery.data]);

  const query = useQuery({
    queryKey: ["related", bookmarkId],
    queryFn: async () => {
      const res = await getRelatedBookmarks(bookmarkId!, 5);
      return (res.data as unknown as BookmarkForUi[]).map((bm) => toUIBookmark(bm, categoryMap));
    },
    enabled: !!bookmarkId,
    staleTime: 60_000,
  });

  return query.data ?? [];
}
