import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { useBookmarks, bookmarkKeys, localDayEndInstant, localDayStartInstant } from "./use-bookmarks";
import type {
  ApiBookmark,
  ApiCategory,
  ApiDomain,
  ApiTag,
  LibraryAggregatesParams,
  ListBookmarksParams,
  SearchParams,
} from "@/lib/api";

const LIBRARY_VIEW_PREFERENCES_KEY = "little-imp-library-view-preferences";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeApiBookmark(overrides: Partial<ApiBookmark> = {}): ApiBookmark {
  return {
    id: "bm-1",
    url: "https://example.com",
    domain: "example.com",
    title: "Example",
    description: "A summary",
    status: "ai_enriched",
    category_id: null,
    favicon_url: null,
    screenshot_url: null,
    is_pinned: 0,
    is_archived: 0,
    is_trashed: 0,
    trashed_at: null,
    read_later: 0,
    read_at: null,
    opened_count: 0,
    last_opened_at: null,
    notes: null,
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
    tags: [],
    ...overrides,
  };
}

function makeApiCategory(overrides: Partial<ApiCategory> = {}): ApiCategory {
  return {
    id: "cat-1",
    name: "Tech",
    parent_id: null,
    color: null,
    icon: null,
    description: null,
    slug: null,
    is_archived: 0,
    is_public: 0,
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
    bookmark_count: 0,
    children: [],
    ...overrides,
  };
}

function makeWrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: qc }, children);
}

// ─── Mock API module ──────────────────────────────────────────────────────────

vi.mock("@/lib/api", () => ({
  DAEMON_URL: "http://127.0.0.1:3210",
  listBookmarks: vi.fn(),
  searchBookmarks: vi.fn(),
  getRelatedBookmarks: vi.fn(),
  createBookmark: vi.fn(),
  updateBookmark: vi.fn(),
  deleteBookmark: vi.fn(),
  restoreBookmark: vi.fn(),
  listCategories: vi.fn(),
  listDomains: vi.fn(),
  listLibraryAggregates: vi.fn(),
  listTags: vi.fn(),
}));

import * as api from "@/lib/api";

type Pagination = {
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
};
type BookmarkListResponse = { data: ApiBookmark[]; pagination: Pagination };
type CategoryTreeResponse = { data: ApiCategory[] };
type DomainListResponse = { data: ApiDomain[] };
type TagListResponse = { data: ApiTag[] };
type LibraryAggregatesResponse = {
  data: {
    total: number;
    categories: Array<{ id: string; name: string; count: number }>;
    tags: Array<{ name: string; count: number }>;
    domains: Array<{ domain: string; count: number }>;
    read: { read: number; unread: number };
    pinned: { pinned: number; unpinned: number };
    read_later: { yes: number; no: number };
  };
};
type SearchHit = ApiBookmark & { snippet: string | null; rank: number | null };
type SearchResponse = {
  data: SearchHit[];
  pagination: Pagination;
  meta: { mode: "keyword" | "semantic" | "hybrid" };
};
type MockedAsyncFn<Args extends unknown[], Result> = ((...args: Args) => Promise<Result>) & {
  mockResolvedValue(value: Result): void;
  mockImplementation(fn: (...args: Args) => Promise<Result>): void;
  mock: { calls: Args[] };
};

const mockedListBookmarks = api.listBookmarks as unknown as MockedAsyncFn<[ListBookmarksParams?], BookmarkListResponse>;
const mockedListCategories = api.listCategories as unknown as MockedAsyncFn<[], CategoryTreeResponse>;
const mockedListDomains = api.listDomains as unknown as MockedAsyncFn<[], DomainListResponse>;
const mockedListLibraryAggregates = (api as unknown as {
  listLibraryAggregates: MockedAsyncFn<[LibraryAggregatesParams?], LibraryAggregatesResponse>;
}).listLibraryAggregates;
const mockedListTags = api.listTags as unknown as MockedAsyncFn<[], TagListResponse>;
const mockedSearchBookmarks = api.searchBookmarks as unknown as MockedAsyncFn<[SearchParams], SearchResponse>;
const mockedUpdateBookmark = api.updateBookmark as unknown as MockedAsyncFn<[string, Record<string, unknown>], { data: ApiBookmark }>;

function pagination(total: number): Pagination {
  return {
    total,
    limit: 200,
    offset: 0,
    has_more: false,
  };
}

function pagePagination(total: number, limit: number, offset: number): Pagination {
  return {
    total,
    limit,
    offset,
    has_more: offset + limit < total,
  };
}

function bookmarkListResponse(data: ApiBookmark[]): BookmarkListResponse {
  return {
    data,
    pagination: pagination(data.length),
  };
}

function bookmarkPageResponse(data: ApiBookmark[], total: number, limit: number, offset: number): BookmarkListResponse {
  return {
    data,
    pagination: pagePagination(total, limit, offset),
  };
}

function categoryTreeResponse(data: ApiCategory[]): CategoryTreeResponse {
  return { data };
}

function domainListResponse(data: ApiDomain[] = []): DomainListResponse {
  return { data };
}

function tagListResponse(data: ApiTag[] = []): TagListResponse {
  return { data };
}

function libraryAggregatesResponse(
  overrides: Partial<LibraryAggregatesResponse["data"]> = {}
): LibraryAggregatesResponse {
  return {
    data: {
      total: 0,
      categories: [],
      tags: [],
      domains: [],
      read: { read: 0, unread: 0 },
      pinned: { pinned: 0, unpinned: 0 },
      read_later: { yes: 0, no: 0 },
      ...overrides,
    },
  };
}

function searchResponse(data: SearchResponse["data"] = []): SearchResponse {
  return {
    data,
    pagination: pagination(data.length),
    meta: { mode: "keyword" },
  };
}

function searchPageResponse(
  data: SearchResponse["data"],
  total: number,
  limit: number,
  offset: number
): SearchResponse {
  return {
    data,
    pagination: pagePagination(total, limit, offset),
    meta: { mode: "keyword" },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockedListCategories.mockResolvedValue(categoryTreeResponse([]));
  mockedListDomains.mockResolvedValue(domainListResponse());
  mockedListLibraryAggregates.mockResolvedValue(libraryAggregatesResponse());
  // Tags the tests filter by exist; a stored filter on an unknown tag is dropped.
  mockedListTags.mockResolvedValue(tagListResponse(
    ["typescript", "react", "saved-tag", "shared-tag", "android", "app", "other"].map((name, index) => ({
      id: `tag-${index}`,
      name,
      description: null,
      created_at: "2024-01-01T00:00:00Z",
      bookmark_count: 1,
    }))
  ));
  mockedListBookmarks.mockResolvedValue(bookmarkListResponse([]));
  mockedSearchBookmarks.mockResolvedValue(searchResponse());
  mockedUpdateBookmark.mockResolvedValue({ data: makeApiBookmark() });
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("useBookmarks — library view preferences", () => {
  it("restores saved local filters, sort, and page size without restoring page offset", async () => {
    localStorage.setItem(
      LIBRARY_VIEW_PREFERENCES_KEY,
      JSON.stringify({
        searchMode: "hybrid",
        selectedTag: "typescript",
        selectedDomain: "example.com",
        readLaterOnly: true,
        readStateFilter: "unread",
        pinnedFilter: "unpinned",
        openActivityFilter: "opened-2-plus",
        dateRange: { from: "2026-05-01", to: "2026-05-31" },
        lastOpenedRange: { from: "2026-06-01", to: null },
        sortBy: "most-opened",
        pageSize: 50,
        pageOffset: 50,
      })
    );

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    expect(result.current.searchMode).toBe("hybrid");
    expect(result.current.selectedTag).toBe("typescript");
    expect(result.current.selectedDomain).toBe("example.com");
    expect(result.current.readLaterOnly).toBe(true);
    expect(result.current.readStateFilter).toBe("unread");
    expect(result.current.pinnedFilter).toBe("unpinned");
    expect(result.current.openActivityFilter).toBe("opened-2-plus");
    expect(result.current.sortBy).toBe("most-opened");
    expect(result.current.pageSize).toBe(50);
    expect(result.current.pagination.offset).toBe(0);
    expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({
      limit: 50,
      offset: 0,
      tag: "typescript",
      domain: "example.com",
      // Stored days are local calendar days; the daemon gets their local bounds as UTC instants.
      date_from: localDayStartInstant(new Date(2026, 4, 1)),
      date_to: localDayEndInstant(new Date(2026, 4, 31)),
      read_later: true,
      read_state: "unread",
      is_pinned: false,
      opened_count_min: 2,
      last_opened_from: localDayStartInstant(new Date(2026, 5, 1)),
      sort: "opened_count",
      direction: "desc",
    }));
  });

  it("persists local preference updates without saving the current page", async () => {
    mockedListBookmarks.mockResolvedValue(bookmarkPageResponse(
      [makeApiBookmark({ id: "bm-1" })],
      75,
      20,
      0
    ));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.setSelectedTag("react"));
    act(() => result.current.setSelectedDomain("example.com"));
    act(() => result.current.setReadLaterOnly(true));
    act(() => result.current.setSortBy("title-az"));
    act(() => result.current.setPageSize(100));
    act(() => result.current.goToNextPage());

    const stored = JSON.parse(localStorage.getItem(LIBRARY_VIEW_PREFERENCES_KEY)!);
    expect(stored).toMatchObject({
      selectedTag: "react",
      selectedDomain: "example.com",
      readLaterOnly: true,
      sortBy: "title-az",
      pageSize: 100,
    });
    expect(stored).not.toHaveProperty("pageOffset");
  });

  it("does not persist a transient route tag when later library preferences change", async () => {
    localStorage.setItem(
      LIBRARY_VIEW_PREFERENCES_KEY,
      JSON.stringify({
        selectedTag: "saved-tag",
      })
    );

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.setSelectedTag("shared-tag", { persist: false }));

    expect(result.current.selectedTag).toBe("shared-tag");
    expect(JSON.parse(localStorage.getItem(LIBRARY_VIEW_PREFERENCES_KEY)!).selectedTag).toBe("saved-tag");

    act(() => result.current.setSortBy("title-az"));

    const stored = JSON.parse(localStorage.getItem(LIBRARY_VIEW_PREFERENCES_KEY)!);
    expect(stored.selectedTag).toBe("saved-tag");
    expect(stored.sortBy).toBe("title-az");
  });

  it("resets saved library preferences back to first-run defaults", async () => {
    localStorage.setItem(
      LIBRARY_VIEW_PREFERENCES_KEY,
      JSON.stringify({
        selectedTag: "typescript",
        selectedDomain: "example.com",
        readLaterOnly: true,
        sortBy: "oldest",
        pageSize: 50,
      })
    );

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.resetLibraryPreferences());

    expect(localStorage.getItem(LIBRARY_VIEW_PREFERENCES_KEY)).toBeNull();
    expect(result.current.selectedTag).toBeNull();
    expect(result.current.selectedDomain).toBeNull();
    expect(result.current.readLaterOnly).toBe(false);
    expect(result.current.sortBy).toBe("newest");
    expect(result.current.pageSize).toBe(20);
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({
        limit: 20,
        offset: 0,
        sort: "created_at",
        direction: "desc",
      }))
    );
  });

  it("ignores invalid stored preference values instead of applying hidden filters", async () => {
    localStorage.setItem(
      LIBRARY_VIEW_PREFERENCES_KEY,
      JSON.stringify({
        searchMode: "unknown-mode",
        readStateFilter: "sometimes",
        pinnedFilter: "loosely",
        openActivityFilter: "often",
        sortBy: "random",
        pageSize: 999,
        dateRange: { from: "2026-02-31", to: "not-a-date" },
        lastOpenedRange: { from: "2026-06-31", to: "2026-07-01" },
      })
    );

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    expect(result.current.searchMode).toBe("keyword");
    expect(result.current.readStateFilter).toBe("all");
    expect(result.current.pinnedFilter).toBe("all");
    expect(result.current.openActivityFilter).toBe("all");
    expect(result.current.sortBy).toBe("newest");
    expect(result.current.pageSize).toBe(20);
    expect(result.current.dateRange).toEqual({ from: null, to: null });
    expect(result.current.lastOpenedRange).toEqual({
      from: null,
      to: new Date(2026, 6, 1),
    });
    const params = mockedListBookmarks.mock.calls[mockedListBookmarks.mock.calls.length - 1]?.[0] ?? {};
    expect(params.date_from).toBeUndefined();
    expect(params.date_to).toBeUndefined();
    expect(params.last_opened_from).toBeUndefined();
    expect(params).toHaveProperty("last_opened_to", localDayEndInstant(new Date(2026, 6, 1)));
  });
});

describe("useBookmarks — initial state", () => {
  it("returns empty arrays before data loads", () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    expect(result.current.bookmarks).toEqual([]);
    expect(result.current.filteredBookmarks).toEqual([]);
    expect(result.current.isLoading).toBe(true);
  });

  it("defaults: searchQuery='', sortBy='newest', searchMode='keyword'", () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    expect(result.current.searchQuery).toBe("");
    expect(result.current.sortBy).toBe("newest");
    expect(result.current.searchMode).toBe("keyword");
    expect(result.current.selectedCategory).toBeNull();
    expect(result.current.selectedTag).toBeNull();
    expect(result.current.selectedDomain).toBeNull();
  });
});

describe("useBookmarks — data normalisation", () => {
  it("normalises API bookmarks to UIBookmark shape", async () => {
    const bm = makeApiBookmark({ id: "bm-42", title: "Hello", description: "Desc" });
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([bm]));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const ui = result.current.bookmarks[0];
    expect(ui.id).toBe("bm-42");
    expect(ui.title).toBe("Hello");
    expect(ui.summary).toBe("Desc");
    expect(ui.domain).toBe("example.com");
    expect(ui.category).toBe("Uncategorized");
    expect(ui.read_later).toBe(0);
  });

  it("falls back to url when title is null", async () => {
    const bm = makeApiBookmark({ title: null });
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([bm]));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.bookmarks[0].title).toBe("https://example.com");
    expect(result.current.bookmarks[0].rawTitle).toBeNull();
  });

  it("resolves category name via categoryMap", async () => {
    mockedListCategories.mockResolvedValue({
      data: [makeApiCategory()],
    });
    const bm = makeApiBookmark({ category_id: "cat-1" });
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([bm]));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.bookmarks[0].category).toBe("Tech"));
  });

  it("uses a local generated fallback favicon when favicon_url is null", async () => {
    const bm = makeApiBookmark({ favicon_url: null, domain: "example.com" });
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([bm]));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.bookmarks[0].favicon).toMatch(/^data:image\/svg\+xml,/);
    expect(result.current.bookmarks[0].favicon).not.toContain("google.com");
  });

  it("normalises local daemon media paths for cached favicons", async () => {
    const bm = makeApiBookmark({ favicon_url: "/media/bookmarks/bm-1/icon" });
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([bm]));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.bookmarks[0].favicon).toBe("http://127.0.0.1:3210/media/bookmarks/bm-1/icon");
  });
});

describe("useBookmarks — multi-tag filter", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([makeApiBookmark()]));
  });

  it("sends several tags with tag_match and clears extras on a plain selection", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.toggleTag("android"));
    act(() => result.current.toggleTag("app"));
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(
        expect.objectContaining({ tag: ["android", "app"], tag_match: "all" })
      )
    );
    expect(result.current.selectedTags).toEqual(["android", "app"]);

    act(() => result.current.setTagMatch("any"));
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({ tag_match: "any" }))
    );

    act(() => result.current.toggleTag("android"));
    await waitFor(() => expect(result.current.selectedTags).toEqual(["app"]));
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(
        expect.objectContaining({ tag: "app", tag_match: undefined })
      )
    );

    act(() => result.current.setSelectedTag("other"));
    expect(result.current.selectedTags).toEqual(["other"]);
  });
});

describe("useBookmarks — sorting", () => {
  const older = makeApiBookmark({ id: "a", created_at: "2023-01-01T00:00:00Z", title: "Banana" });
  const newer = makeApiBookmark({ id: "b", created_at: "2024-06-01T00:00:00Z", title: "Apple" });

  beforeEach(() => {
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([older, newer]));
  });

  it("requests created_at descending by default and keeps server order", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({
      sort: "created_at",
      direction: "desc",
    }));
    expect(result.current.filteredBookmarks.map((b) => b.id)).toEqual(["a", "b"]);
  });

  it("requests created_at ascending when sortBy=oldest", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.setSortBy("oldest"));
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({
        sort: "created_at",
        direction: "asc",
      }))
    );
  });

  it("requests title ascending when sortBy=title-az", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.setSortBy("title-az"));
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({
        sort: "title",
        direction: "asc",
      }))
    );
  });

  it("requests opened_count descending when sortBy=most-opened", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.setSortBy("most-opened"));
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({
        sort: "opened_count",
        direction: "desc",
      }))
    );
  });

  it.each(["keyword", "semantic", "hybrid"] as const)("defaults %s search to relevance without changing library sorting", async (mode) => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    act(() => result.current.setSortBy("oldest"));
    act(() => result.current.setSearchMode(mode));
    act(() => result.current.setSearchQuery("react"));
    await waitFor(() => expect(mockedSearchBookmarks).toHaveBeenCalled(), { timeout: 2000 });
    const params = mockedSearchBookmarks.mock.calls.at(-1)![0];
    expect(params).toMatchObject({ q: "react", mode });
    expect(params).not.toHaveProperty("sort");
    expect(params).not.toHaveProperty("direction");
    expect(result.current.sortBy).toBe("relevance");
    act(() => result.current.setSortBy("title-az"));
    await waitFor(() => expect(mockedSearchBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "title" })));
    act(() => result.current.setSearchQuery(""));
    expect(result.current.sortBy).toBe("oldest");
    act(() => result.current.setSearchQuery("typescript"));
    expect(result.current.sortBy).toBe("relevance");
  });

  it("passes sort params to search requests", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.setSearchQuery("react"));
    act(() => result.current.setSortBy("last-opened-newest"));

    await waitFor(() =>
      expect(mockedSearchBookmarks).toHaveBeenCalledWith(expect.objectContaining({
        q: "react",
        sort: "last_opened_at",
        direction: "desc",
      })),
      { timeout: 2000 }
    );
  });
});

describe("useBookmarks — search", () => {
  it("does not call searchBookmarks when searchQuery is empty", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    expect(mockedSearchBookmarks).not.toHaveBeenCalled();
    expect(mockedListBookmarks).toHaveBeenCalled();
  });

  it("calls searchBookmarks when searchQuery is set (after debounce)", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.setSearchQuery("react"));

    // Wait for the debounce (300ms) and then for the search call
    await waitFor(() => expect(mockedSearchBookmarks).toHaveBeenCalled(), { timeout: 2000 });
  });

  it("passes the read-later filter to list and search requests", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.setReadLaterOnly(true));
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({ read_later: true }))
    );

    act(() => result.current.setSearchQuery("react"));
    await waitFor(() =>
      expect(mockedSearchBookmarks).toHaveBeenCalledWith(expect.objectContaining({ read_later: true })),
      { timeout: 2000 }
    );
  });

  it("passes parity filters to list and search requests", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.setReadStateFilter("unread"));
    act(() => result.current.setPinnedFilter("pinned"));
    act(() => result.current.setOpenActivityFilter("opened-2-plus"));
    act(() =>
      result.current.setLastOpenedRange({
        from: new Date(2026, 5, 1),
        to: new Date(2026, 5, 2),
      })
    );
    const lastOpenedFrom = localDayStartInstant(new Date(2026, 5, 1));
    const lastOpenedTo = localDayEndInstant(new Date(2026, 5, 2));

    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(
        expect.objectContaining({
          read_state: "unread",
          is_pinned: true,
          opened_count_min: 2,
          last_opened_from: lastOpenedFrom,
          last_opened_to: lastOpenedTo,
        })
      )
    );
    expect(result.current.libraryParityFilterParams).toEqual({
      read_state: "unread",
      is_pinned: true,
      opened_count_min: 2,
      last_opened_from: lastOpenedFrom,
      last_opened_to: lastOpenedTo,
    });

    act(() => result.current.setSearchQuery("react"));
    await waitFor(() =>
      expect(mockedSearchBookmarks).toHaveBeenCalledWith(
        expect.objectContaining({
          read_state: "unread",
          is_pinned: true,
          opened_count_min: 2,
          last_opened_from: lastOpenedFrom,
          last_opened_to: lastOpenedTo,
        })
      ),
      { timeout: 2000 }
    );
  });

  it("invalidates active search results after read-later updates", async () => {
    const bookmark = makeApiBookmark({ id: "bm-read-later", title: "React Guide", read_later: 1 });
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([bookmark]));
    mockedSearchBookmarks.mockResolvedValue(searchResponse([{ ...bookmark, snippet: null, rank: 1 }]));
    mockedUpdateBookmark.mockResolvedValue({ data: { ...bookmark, read_later: 0 } });

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.setReadLaterOnly(true));
    act(() => result.current.setSearchQuery("react"));
    await waitFor(() => expect(mockedSearchBookmarks).toHaveBeenCalled(), { timeout: 2000 });

    const searchCallsBeforeUpdate = mockedSearchBookmarks.mock.calls.length;

    act(() => result.current.clearReadLater("bm-read-later"));

    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenCalledWith("bm-read-later", { read_later: 0 }));
    await waitFor(() => expect(mockedSearchBookmarks.mock.calls.length).toBeGreaterThan(searchCallsBeforeUpdate));
  });
});

describe("useBookmarks — pagination", () => {
  it("requests daemon library pages and exposes page metadata", async () => {
    mockedListBookmarks.mockImplementation(async (params = {}) => {
      const limit = params.limit ?? 20;
      const offset = params.offset ?? 0;
      if (offset === 20) {
        return bookmarkPageResponse(
          [makeApiBookmark({ id: "bm-21", title: "Second page" })],
          21,
          limit,
          offset
        );
      }
      return bookmarkPageResponse(
        [makeApiBookmark({ id: "bm-1", title: "First page" })],
        21,
        limit,
        offset
      );
    });

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 20, offset: 0 }));
    expect(result.current.pagination.total).toBe(21);
    expect(result.current.currentPage).toBe(1);
    expect(result.current.pageStart).toBe(1);
    expect(result.current.pageEnd).toBe(1);
    expect(result.current.filteredBookmarks.map((bookmark) => bookmark.id)).toEqual(["bm-1"]);

    act(() => result.current.goToNextPage());

    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 20, offset: 20 }))
    );
    await waitFor(() => expect(result.current.filteredBookmarks.map((bookmark) => bookmark.id)).toEqual(["bm-21"]));
    expect(result.current.currentPage).toBe(2);
    expect(result.current.totalPages).toBe(2);
    expect(result.current.pageStart).toBe(21);
    expect(result.current.pageEnd).toBe(21);
  });

  it("uses daemon pagination for search results", async () => {
    const first = makeApiBookmark({ id: "bm-search-1", title: "Search page one" });
    const second = makeApiBookmark({ id: "bm-search-21", title: "Search page two" });
    mockedSearchBookmarks.mockImplementation(async (params) => {
      const limit = params.limit ?? 20;
      const offset = params.offset ?? 0;
      if (offset === 20) {
        return searchPageResponse([{ ...second, snippet: null, rank: 0.5 }], 21, limit, offset);
      }
      return searchPageResponse([{ ...first, snippet: null, rank: 1 }], 21, limit, offset);
    });

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.setSearchQuery("react"));

    await waitFor(() =>
      expect(mockedSearchBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 20, offset: 0 })),
      { timeout: 2000 }
    );

    act(() => result.current.goToNextPage());

    await waitFor(() =>
      expect(mockedSearchBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 20, offset: 20 })),
      { timeout: 2000 }
    );
    await waitFor(() =>
      expect(result.current.filteredBookmarks.map((bookmark) => bookmark.id)).toEqual(["bm-search-21"])
    );
  });

  it("updates the page selection key immediately when search input changes", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    const initialSelectionKey = result.current.pageSelectionKey;

    act(() => result.current.setSearchQuery("react"));

    expect(result.current.pageSelectionKey).not.toBe(initialSelectionKey);
    expect(JSON.parse(result.current.pageSelectionKey)).toMatchObject({
      q: "react",
      pageOffset: 0,
    });
  });

  it("resets to the first page when filters or page size change", async () => {
    mockedListBookmarks.mockImplementation(async (params = {}) => {
      const limit = params.limit ?? 20;
      const offset = params.offset ?? 0;
      return bookmarkPageResponse(
        [makeApiBookmark({ id: `bm-${offset}`, title: `Offset ${offset}` })],
        60,
        limit,
        offset
      );
    });

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.goToNextPage());
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 20, offset: 20 }))
    );

    act(() => result.current.setSelectedDomain("example.com"));
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(
        expect.objectContaining({ domain: "example.com", limit: 20, offset: 0 })
      )
    );

    act(() => result.current.goToNextPage());
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(
        expect.objectContaining({ domain: "example.com", limit: 20, offset: 20 })
      )
    );

    act(() => result.current.setPageSize(50));
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(
        expect.objectContaining({ domain: "example.com", limit: 50, offset: 0 })
      )
    );
  });

  it("recovers from an empty out-of-range daemon page", async () => {
    mockedListBookmarks.mockImplementation(async (params = {}) => {
      const limit = params.limit ?? 20;
      const offset = params.offset ?? 0;
      if (offset === 20) {
        return bookmarkPageResponse([], 19, limit, offset);
      }
      return bookmarkPageResponse(
        [makeApiBookmark({ id: "bm-valid", title: "Valid page" })],
        19,
        limit,
        offset
      );
    });

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.goToNextPage());

    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenCalledWith(expect.objectContaining({ limit: 20, offset: 20 }))
    );
    await waitFor(() => {
      expect(result.current.currentPage).toBe(1);
      expect(result.current.filteredBookmarks.map((bookmark) => bookmark.id)).toEqual(["bm-valid"]);
    });
  });
});

describe("useBookmarks — bookmark mutation patches", () => {
  it("sends supported detail mutations through the central API client", async () => {
    mockedListCategories.mockResolvedValue(categoryTreeResponse([
      makeApiCategory({ id: "cat-2", name: "Research" }),
    ]));
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([makeApiBookmark({ id: "bm-1" })]));
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    await act(async () => { await result.current.updateBookmarkField("bm-1", "title", "Renamed"); });
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { title: "Renamed" }));

    act(() => result.current.updateBookmarkTags("bm-1", ["typescript", "testing"]));
    await waitFor(() =>
      expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { tags: ["typescript", "testing"] })
    );

    await act(async () => { await result.current.updateBookmarkCategory("bm-1", "Research"); });
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { category_id: "cat-2" }));

    act(() => result.current.pinBookmark("bm-1"));
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { is_pinned: 1 }));

    act(() => result.current.unpinBookmark("bm-1"));
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { is_pinned: 0 }));

    act(() => result.current.markReadLater("bm-1"));
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { read_later: 1 }));

    act(() => result.current.clearReadLater("bm-1"));
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { read_later: 0 }));

    act(() => result.current.archiveBookmark("bm-1"));
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { is_archived: 1 }));

    act(() => result.current.unarchiveBookmark("bm-1"));
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { is_archived: 0 }));

    act(() => result.current.markAsRead("bm-1"));
    await waitFor(() =>
      expect(mockedUpdateBookmark).toHaveBeenLastCalledWith(
        "bm-1",
        expect.objectContaining({ read_at: expect.any(String) })
      )
    );

    act(() => result.current.markAsUnread("bm-1"));
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { read_at: null }));

    await act(async () => { await result.current.updateBookmarkNotes("bm-1", "note"); });
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { notes: "note" }));

    await act(async () => { await result.current.updateBookmarkNotes("bm-1", null); });
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { notes: null }));
  });

  it("does not send unsupported URL or summary edits to the daemon", async () => {
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([makeApiBookmark({ id: "bm-1" })]));
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    await act(async () => { await result.current.updateBookmarkField("bm-1", "url", "https://example.com/new"); });
    await act(async () => { await result.current.updateBookmarkField("bm-1", "summary", "new summary"); });

    expect(mockedUpdateBookmark).not.toHaveBeenCalled();
  });

  it("refreshes category and library aggregates after bookmark category and tag changes", async () => {
    mockedListCategories.mockResolvedValue(categoryTreeResponse([
      makeApiCategory({ id: "cat-research", name: "Research", bookmark_count: 0 }),
    ]));
    mockedListLibraryAggregates.mockResolvedValue(libraryAggregatesResponse({
      categories: [{ id: "cat-research", name: "Research", count: 1 }],
      tags: [{ name: "typescript", count: 1 }],
    }));
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([makeApiBookmark({ id: "bm-1" })]));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    const categoryCallsBeforeCategoryChange = mockedListCategories.mock.calls.length;
    const aggregateCallsBeforeCategoryChange = mockedListLibraryAggregates.mock.calls.length;
    await act(async () => { await result.current.updateBookmarkCategory("bm-1", "Research"); });
    await waitFor(() => expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { category_id: "cat-research" }));
    await waitFor(() =>
      expect(mockedListCategories.mock.calls.length).toBeGreaterThan(categoryCallsBeforeCategoryChange)
    );
    await waitFor(() =>
      expect(mockedListLibraryAggregates.mock.calls.length).toBeGreaterThan(aggregateCallsBeforeCategoryChange)
    );

    const aggregateCallsBeforeTagChange = mockedListLibraryAggregates.mock.calls.length;
    act(() => result.current.updateBookmarkTags("bm-1", ["typescript", "testing"]));
    await waitFor(() =>
      expect(mockedUpdateBookmark).toHaveBeenLastCalledWith("bm-1", { tags: ["typescript", "testing"] })
    );
    await waitFor(() =>
      expect(mockedListLibraryAggregates.mock.calls.length).toBeGreaterThan(aggregateCallsBeforeTagChange)
    );
  });
});

describe("useBookmarks — recentBookmarks", () => {
  it("returns up to 5 most recently saved bookmarks", async () => {
    const bookmarks = Array.from({ length: 7 }, (_, i) =>
      makeApiBookmark({ id: `bm-${i}`, created_at: `2024-0${i + 1}-01T00:00:00Z` })
    );
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse(bookmarks));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    expect(result.current.recentBookmarks).toHaveLength(5);
  });
});

describe("useBookmarks — tag / category / domain aggregates", () => {
  it("uses library aggregate counts independent of the loaded bookmark page", async () => {
    const pageBookmark = makeApiBookmark({
      id: "bm-page",
      tags: ["page-only"],
      domain: "page.example.com",
      category_id: "cat-page",
    });
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([pageBookmark]));
    mockedListCategories.mockResolvedValue(categoryTreeResponse([
      makeApiCategory({ id: "cat-research", name: "Research", bookmark_count: 1 }),
      makeApiCategory({ id: "cat-guides", name: "Guides", bookmark_count: 1 }),
    ]));
    mockedListLibraryAggregates.mockResolvedValue(libraryAggregatesResponse({
      total: 75,
      categories: [
        { id: "cat-research", name: "Research", count: 42 },
        { id: "cat-guides", name: "Guides", count: 33 },
      ],
      tags: [
        { name: "typescript", count: 42 },
        { name: "react", count: 12 },
      ],
      domains: [
        { domain: "docs.example.com", count: 50 },
        { domain: "blog.example.com", count: 25 },
      ],
      read: { read: 20, unread: 55 },
      pinned: { pinned: 7, unpinned: 68 },
      read_later: { yes: 9, no: 66 },
    }));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    expect(result.current.categories.map((category) => ({ id: category.id, count: category.count }))).toEqual([
      { id: "cat-research", count: 42 },
      { id: "cat-guides", count: 33 },
    ]);
    expect(result.current.tags).toEqual([
      { tag: "typescript", count: 42 },
      { tag: "react", count: 12 },
    ]);
    expect(result.current.domains).toEqual([
      { domain: "docs.example.com", count: 50 },
      { domain: "blog.example.com", count: 25 },
    ]);
    expect(result.current.tags.some((tag) => tag.tag === "page-only")).toBe(false);
    expect(result.current.domains.some((domain) => domain.domain === "page.example.com")).toBe(false);
  });

  it("keeps navigation aggregate counts independent of selected library filters", async () => {
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([]));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });
    await waitFor(() => expect(mockedListLibraryAggregates).toHaveBeenCalledWith({ list_limit: 200 }));

    act(() => {
      result.current.setSelectedTag("typescript");
      result.current.setSelectedDomain("docs.example.com");
      result.current.setReadLaterOnly(true);
      result.current.setPinnedFilter("pinned");
    });

    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({
        tag: "typescript",
        domain: "docs.example.com",
        read_later: true,
        is_pinned: true,
      }))
    );
    expect(
      mockedListLibraryAggregates.mock.calls.every(([params]) => JSON.stringify(params) === JSON.stringify({ list_limit: 200 }))
    ).toBe(true);
  });

  it("uses aggregate tag counts independent of the loaded bookmark page", async () => {
    const bm1 = makeApiBookmark({ id: "a", tags: ["ts", "react"] });
    const bm2 = makeApiBookmark({ id: "b", tags: ["ts"] });
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([bm1, bm2]));
    mockedListLibraryAggregates.mockResolvedValue(libraryAggregatesResponse({
      tags: [
        { name: "typescript", count: 42 },
        { name: "react", count: 12 },
      ],
    }));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    expect(result.current.tags).toEqual([
      { tag: "typescript", count: 42 },
      { tag: "react", count: 12 },
    ]);
    expect(result.current.tags.some((t) => t.tag === "ts")).toBe(false);
  });

  it("keeps full tag counts available when the current bookmark page is empty", async () => {
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([]));
    mockedListLibraryAggregates.mockResolvedValue(libraryAggregatesResponse({
      tags: [{ name: "react", count: 7 }],
    }));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    const react = result.current.tags.find((t) => t.tag === "react");
    expect(react?.count).toBe(7);
  });

  it("builds category navigation from the full category tree, including empty nested categories", async () => {
    mockedListCategories.mockResolvedValue(categoryTreeResponse([
      makeApiCategory({
        id: "cat-research",
        name: "Research",
        bookmark_count: 0,
        children: [
          makeApiCategory({
            id: "cat-ai",
            name: "AI Papers",
            parent_id: "cat-research",
            bookmark_count: 0,
          }),
        ],
      }),
      makeApiCategory({
        id: "cat-tools",
        name: "Tools",
        bookmark_count: 1,
      }),
    ]));
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([
      makeApiBookmark({ id: "bm-tools", category_id: "cat-tools" }),
    ]));
    mockedListLibraryAggregates.mockResolvedValue(libraryAggregatesResponse({
      categories: [{ id: "cat-tools", name: "Tools", count: 1 }],
    }));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    expect(result.current.categories).toEqual([
      {
        id: "cat-research",
        name: "Research",
        count: 0,
        parentId: null,
        depth: 0,
        color: null,
        icon: null,
        description: null,
        slug: null,
        is_archived: 0,
        is_public: 0,
      },
      {
        id: "cat-ai",
        name: "AI Papers",
        count: 0,
        parentId: "cat-research",
        depth: 1,
        color: null,
        icon: null,
        description: null,
        slug: null,
        is_archived: 0,
        is_public: 0,
      },
      {
        id: "cat-tools",
        name: "Tools",
        count: 1,
        parentId: null,
        depth: 0,
        color: null,
        icon: null,
        description: null,
        slug: null,
        is_archived: 0,
        is_public: 0,
      },
    ]);
  });

  it("sends selected category IDs to list and search filters", async () => {
    mockedListCategories.mockResolvedValue(categoryTreeResponse([
      makeApiCategory({ id: "cat-research", name: "Research" }),
    ]));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.setSelectedCategory("Research"));

    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({
        category_id: "cat-research",
      }))
    );

    act(() => result.current.setSearchQuery("vector"));

    await waitFor(
      () => expect(mockedSearchBookmarks).toHaveBeenCalledWith(expect.objectContaining({
        category_id: "cat-research",
      })),
      { timeout: 2000 }
    );
  });

  it("tracks selected category id separately from the category-name filter", async () => {
    mockedListCategories.mockResolvedValue(categoryTreeResponse([
      makeApiCategory({ id: "cat-one", name: "Notes" }),
      makeApiCategory({ id: "cat-two", name: "Notes" }),
    ]));

    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.setSelectedCategory("Notes", "cat-two"));

    expect(result.current.selectedCategory).toBe("Notes");
    expect(result.current.selectedCategoryId).toBe("cat-two");
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(expect.objectContaining({
        category_id: "cat-two",
      }))
    );
  });

  it("refreshes category metadata and library aggregates after an import completes", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    const categoryCallsBeforeImport = mockedListCategories.mock.calls.length;
    const aggregateCallsBeforeImport = mockedListLibraryAggregates.mock.calls.length;

    act(() => result.current.importBookmarks());

    await waitFor(() => expect(mockedListCategories.mock.calls.length).toBeGreaterThan(categoryCallsBeforeImport));
    await waitFor(() => expect(mockedListLibraryAggregates.mock.calls.length).toBeGreaterThan(aggregateCallsBeforeImport));
  });
});

describe("useBookmarks — local-day date filters", () => {
  it("sends the picked local day's bounds as UTC instants and persists the local day", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    const picked = new Date(2026, 0, 15); // local midnight, as react-day-picker returns it
    act(() => result.current.setDateRange({ from: picked, to: picked }));

    const expectedFrom = new Date(2026, 0, 15, 0, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z");
    const expectedTo = new Date(2026, 0, 15, 23, 59, 59).toISOString().replace(/\.\d{3}Z$/, "Z");
    await waitFor(() =>
      expect(mockedListBookmarks).toHaveBeenLastCalledWith(
        expect.objectContaining({ date_from: expectedFrom, date_to: expectedTo })
      )
    );
    expect(JSON.parse(localStorage.getItem(LIBRARY_VIEW_PREFERENCES_KEY)!).dateRange).toEqual({
      from: "2026-01-15",
      to: "2026-01-15",
    });
  });

  it("formats instants without milliseconds and keeps the local calendar day", () => {
    const day = new Date(2026, 2, 5);
    expect(localDayStartInstant(day)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(new Date(localDayStartInstant(day)).getDate()).toBe(5);
    expect(new Date(localDayEndInstant(day)).getDate()).toBe(5);
    expect(new Date(localDayEndInstant(day)).getHours()).toBe(23);
  });
});

describe("useBookmarks — review regressions", () => {
  it("drops a stored tag filter whose tag no longer exists", async () => {
    localStorage.setItem(LIBRARY_VIEW_PREFERENCES_KEY, JSON.stringify({ selectedTag: "deleted-tag" }));
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    expect(result.current.selectedTag).toBe("deleted-tag");
    await waitFor(() => expect(result.current.selectedTag).toBeNull());
  });

  it("refetches the tag list once before dropping a tag the cached list does not know yet", async () => {
    const tag = (name: string) => ({ id: `tag-${name}`, name, description: null, created_at: "2024-01-01T00:00:00Z", bookmark_count: 1 });
    // The first (cached) list predates the tag; the fresh list has it.
    let tagListCalls = 0;
    mockedListTags.mockImplementation(async () => {
      tagListCalls += 1;
      return tagListResponse(tagListCalls === 1 ? [tag("other")] : [tag("other"), tag("just-created")]);
    });
    localStorage.setItem(LIBRARY_VIEW_PREFERENCES_KEY, JSON.stringify({ selectedTag: "just-created" }));
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(tagListCalls).toBe(2));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(result.current.selectedTag).toBe("just-created");
  });

  it("refreshes the full tag list after adding a bookmark", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: qc }, children);
    (api.createBookmark as unknown as { mockResolvedValue: (value: unknown) => void })
      .mockResolvedValue({ data: makeApiBookmark({ id: "bm-new" }) });
    const { result } = renderHook(() => useBookmarks(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    await act(async () => { await result.current.addBookmark("https://example.com/new", { tags: ["fresh"] }); });
    const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    expect(keys).toContain(JSON.stringify(bookmarkKeys.tags));
  });

  it("applies a session-only Later filter without persisting it", async () => {
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    act(() => result.current.setReadLaterOnly(true, { persist: false }));
    expect(result.current.readLaterOnly).toBe(true);
    act(() => result.current.setReadStateFilter("unread"));
    expect(JSON.parse(localStorage.getItem(LIBRARY_VIEW_PREFERENCES_KEY)!).readLaterOnly).toBe(false);
  });

  it("keeps the current page and its error when a page fetch fails", async () => {
    mockedListBookmarks.mockImplementation(async (params: ListBookmarksParams) => {
      if ((params.offset ?? 0) > 0) throw new Error("daemon down");
      return bookmarkPageResponse([makeApiBookmark({ id: "bm-1" })], 45, 20, 0);
    });
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.goToNextPage());
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 3000 });
    // Not silently reset to page 1 (which would hide the error).
    expect(result.current.pagination.offset).toBe(20);
    expect(result.current.canGoPreviousPage).toBe(true);
  });

  it("does not let a late failure roll back another bookmark's successful update", async () => {
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([
      makeApiBookmark({ id: "bm-a" }),
      makeApiBookmark({ id: "bm-b" }),
    ]));
    let rejectA: (error: Error) => void = () => undefined;
    mockedUpdateBookmark.mockImplementation(((id: string) =>
      id === "bm-a"
        ? new Promise((_, reject) => { rejectA = reject; })
        : Promise.resolve({ data: makeApiBookmark({ id }) })) as never);
    const { result } = renderHook(() => useBookmarks(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.bookmarks).toHaveLength(2), { timeout: 3000 });
    // Server state after B succeeds.
    mockedListBookmarks.mockResolvedValue(bookmarkListResponse([
      makeApiBookmark({ id: "bm-a" }),
      makeApiBookmark({ id: "bm-b", read_later: 1 }),
    ]));

    const a = result.current.setReadLater("bm-a", true).catch(() => undefined);
    await act(async () => { await result.current.setReadLater("bm-b", true); });
    await act(async () => { rejectA(new Error("not found")); await a; });

    await waitFor(() => {
      const byId = Object.fromEntries(result.current.bookmarks.map((b) => [b.id, b.read_later]));
      expect(byId).toEqual({ "bm-a": 0, "bm-b": 1 });
    });
  });

  it("patches the open detail record so a second tag edit builds on the first", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: qc }, children);
    // Opened from the palette: not in the loaded list, only in the detail cache.
    qc.setQueryData(["bookmark-detail", "bm-off-page"], { data: makeApiBookmark({ id: "bm-off-page", tags: ["x"] }) });
    let resolveFirst: (value: unknown) => void = () => undefined;
    vi.mocked(api.updateBookmark).mockImplementationOnce((() => new Promise((resolve) => { resolveFirst = resolve; })) as never);
    const { result } = renderHook(() => useBookmarks(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    act(() => result.current.updateBookmarkTags("bm-off-page", ["x", "a"]));
    await waitFor(() =>
      expect(qc.getQueryData<{ data: ApiBookmark }>(["bookmark-detail", "bm-off-page"])?.data.tags).toEqual(["x", "a"])
    );
    await act(async () => { resolveFirst({ data: makeApiBookmark({ id: "bm-off-page", tags: ["x", "a"] }) }); });
  });
});

describe("useBookmarks — bulk batches", () => {
  it("refreshes the library once after a batch of updates and deletes, not per item", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: qc }, children);
    vi.mocked(api.deleteBookmark).mockResolvedValue(undefined as never);
    const { result } = renderHook(() => useBookmarks(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });

    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const keysOf = () => invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));

    await act(async () => {
      await result.current.runBatch(() => Promise.allSettled([
        result.current.setReadLater("bm-1", true),
        result.current.setReadLater("bm-2", true),
        result.current.setBookmarkCategory("bm-3", null),
        result.current.deleteBookmark("bm-4"),
        result.current.deleteBookmark("bm-5"),
      ]));
    });

    const keys = keysOf();
    expect(keys.filter((key) => key === JSON.stringify(bookmarkKeys.all))).toHaveLength(1);
    expect(keys.filter((key) => key === JSON.stringify(bookmarkKeys.lists()))).toHaveLength(0);
    expect(keys.filter((key) => key === JSON.stringify([...bookmarkKeys.all, "aggregates"]))).toHaveLength(0);
    expect(keys.filter((key) => key === JSON.stringify(["search"]))).toHaveLength(1);

    // Outside a batch, single mutations still refresh on their own.
    invalidate.mockClear();
    await act(async () => { await result.current.setReadLater("bm-1", false); });
    expect(keysOf()).toContain(JSON.stringify(bookmarkKeys.lists()));
  });

  it("still refreshes once when every item in the batch fails", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: qc }, children);
    mockedUpdateBookmark.mockImplementation(async () => { throw new Error("offline"); });
    const { result } = renderHook(() => useBookmarks(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });
    const invalidate = vi.spyOn(qc, "invalidateQueries");

    await act(async () => {
      await result.current.runBatch(() => Promise.allSettled([
        result.current.setReadLater("bm-1", true),
        result.current.setReadLater("bm-2", true),
      ]));
    });

    const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    expect(keys.filter((key) => key === JSON.stringify(bookmarkKeys.all))).toHaveLength(1);
  });
});
