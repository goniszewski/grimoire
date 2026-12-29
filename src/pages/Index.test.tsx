/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { QueryClientProvider, QueryClient } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Index from "./Index";
import type { UIBookmark, useBookmarks } from "@/hooks/use-bookmarks";
import { usePreferences } from "@/hooks/use-preferences";
import { useUpdateCheck } from "@/hooks/use-update-check";

const tokensCss = readFileSync(resolve(process.cwd(), "tokens.css"), "utf8");
const indexCss = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");

vi.mock("@/hooks/use-bookmarks", () => ({
  LIBRARY_PAGE_SIZE_OPTIONS: [20, 50, 100],
  useBookmarks: vi.fn(() => mockStore),
  useRelatedBookmarks: vi.fn(() => []),
}));

vi.mock("@/hooks/use-daemon-status", () => ({
  useDaemonStatus: vi.fn(() => ({ online: true, isChecking: false })),
}));

vi.mock("@/hooks/use-settings", () => ({
  useSettings: vi.fn(() => ({ aiEnabled: false, isLoading: false })),
}));

vi.mock("@/hooks/use-preferences", () => ({
  usePreferences: vi.fn(() => ({
    showButtonLabels: true,
    viewMode: "grid",
    galleryImagesOnly: false,
    updatePreferences: vi.fn(),
  })),
}));

vi.mock("@/hooks/use-app-lock", () => ({
  useAppLock: vi.fn(() => ({
    locked: false,
    unlock: vi.fn(),
    hasPassword: false,
    autoLockMinutes: 0,
    setPassword: vi.fn(),
    changePassword: vi.fn(),
    removePassword: vi.fn(),
    setAutoLockMinutes: vi.fn(),
    lockNow: vi.fn(),
  })),
}));

vi.mock("@/components/AppSidebar", () => ({
  AppSidebar: ({ totalCount }: { totalCount: number }) => <aside>Sidebar {totalCount}</aside>,
}));

vi.mock("@/components/SearchBar", () => ({
  SearchBar: () => <input aria-label="Search bookmarks" />,
}));

vi.mock("@/components/BookmarkCard", () => ({
  BookmarkCard: ({
    bookmark,
    selectionMode,
    selected,
    onToggleSelect,
  }: {
    bookmark: UIBookmark;
    selectionMode: boolean;
    selected: boolean;
    onToggleSelect: (id: string) => void;
  }) => (
    <article>
      <button type="button" onClick={() => selectionMode && onToggleSelect(bookmark.id)}>
        Toggle {bookmark.title}
      </button>
      {selected && <span>{bookmark.title} selected</span>}
    </article>
  ),
}));

vi.mock("@/components/BookmarkDetail", () => ({ BookmarkDetail: () => null }));
vi.mock("@/components/AddBookmarkDialog", () => ({
  AddBookmarkDialog: ({ open }: { open: boolean }) => (open ? <div data-testid="add-dialog" /> : null),
}));
vi.mock("@/components/ImportDialog", () => ({ ImportDialog: () => null }));
vi.mock("@/components/AIPalette", () => ({ AIPalette: () => null }));
vi.mock("@/components/DaemonOfflineBanner", () => ({ DaemonOfflineBanner: () => null }));
vi.mock("@/components/DegradedModeBanner", () => ({ DegradedModeBanner: () => null }));
vi.mock("@/components/UpdateAvailableBanner", () => ({
  UpdateAvailableBanner: ({ latestTag, currentVersion, onDismiss }: { latestTag: string; currentVersion: string; onDismiss: () => void }) => (
    <div data-testid="update-banner">
      <span data-testid="update-tag">{latestTag}</span>
      <span data-testid="update-version">{currentVersion}</span>
      <button data-testid="dismiss-update" onClick={onDismiss}>Dismiss</button>
    </div>
  ),
}));
vi.mock("@/hooks/use-update-check", () => ({
  useUpdateCheck: vi.fn(() => ({
    showBanner: false,
    dismiss: vi.fn(),
    result: null,
    loading: false,
  })),
}));
vi.mock("@/components/GuidedTour", () => ({ GuidedTour: () => null }));
vi.mock("@/components/KeyboardShortcuts", () => ({ KeyboardShortcuts: () => null }));
vi.mock("@/components/ThemeToggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/components/DateRangeFilter", () => ({ DateRangeFilter: () => null }));
vi.mock("@/components/ExportMenu", () => ({
  ExportMenu: ({ filters }: { filters?: Record<string, unknown> }) => (
    <output data-testid="export-filters">{JSON.stringify(filters ?? {})}</output>
  ),
}));
vi.mock("@/components/PreferencesDialog", () => ({ PreferencesDialog: () => null }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

function makeBookmark(index: number): UIBookmark {
  return {
    id: `bm-${index}`,
    url: `https://example.com/${index}`,
    title: `Bookmark ${index}`,
    rawTitle: `Bookmark ${index}`,
    summary: "",
    domain: "example.com",
    favicon: "",
    screenshot: null,
    tags: [],
    category: "Uncategorized",
    category_id: null,
    status: "indexed",
    savedAt: "2026-06-01T08:00:00Z",
    updatedAt: "2026-06-01T08:00:00Z",
    is_pinned: 0,
    is_archived: 0,
    read_later: 0,
    read_at: null,
    opened_count: 0,
    last_opened_at: null,
    notes: null,
  };
}

type MockStore = ReturnType<typeof useBookmarks>;

let mockStore: MockStore;

function makeStore(overrides: Partial<MockStore> = {}): MockStore {
  const bookmarks = Array.from({ length: 20 }, (_, index) => makeBookmark(index + 1));

  return {
    bookmarks,
    filteredBookmarks: bookmarks,
    recentBookmarks: bookmarks.slice(0, 5),
    pagination: { total: 55, limit: 20, offset: 0, has_more: true },
    pageSize: 20,
    setPageSize: vi.fn(),
    currentPage: 1,
    totalPages: 3,
    pageStart: 1,
    pageEnd: 20,
    canGoPreviousPage: false,
    canGoNextPage: true,
    goToPreviousPage: vi.fn(),
    goToNextPage: vi.fn(),
    isFetchingPage: false,
    pageSelectionKey: "page-1",
    libraryParityFilterParams: {},
    dateFilterParams: { date_from: undefined, date_to: undefined },
    debouncedSearchQuery: "",
    hasCustomLibraryPreferences: false,
    resetLibraryPreferences: vi.fn(),
    categories: [],
    categoriesLoading: false,
    categoriesError: false,
    tags: [],
    tagsTotal: 0,
    domains: [],
    domainsTotal: 0,
    searchQuery: "",
    setSearchQuery: vi.fn(),
    searchMode: "keyword" as const,
    setSearchMode: vi.fn(),
    selectedCategory: null,
    selectedCategoryId: null,
    setSelectedCategory: vi.fn(),
    selectedTag: null,
    setSelectedTag: vi.fn(),
    selectedTags: [] as string[],
    toggleTag: vi.fn(),
    tagMatch: "all" as const,
    setTagMatch: vi.fn(),
    tagFilterParam: { tag: undefined, tag_match: undefined } as { tag?: string | string[]; tag_match?: "all" | "any" },
    selectedDomain: null,
    setSelectedDomain: vi.fn(),
    readLaterOnly: false,
    setReadLaterOnly: vi.fn(),
    readStateFilter: "all" as const,
    setReadStateFilter: vi.fn(),
    pinnedFilter: "all" as const,
    setPinnedFilter: vi.fn(),
    openActivityFilter: "all" as const,
    setOpenActivityFilter: vi.fn(),
    lastOpenedRange: { from: null, to: null },
    setLastOpenedRange: vi.fn(),
    dateRange: { from: null, to: null },
    setDateRange: vi.fn(),
    sortBy: "newest" as const,
    setSortBy: vi.fn(),
    addBookmark: vi.fn(),
    deleteBookmark: vi.fn(),
    restoreBookmark: vi.fn(),
    runBatch: vi.fn(<T,>(work: () => Promise<T>) => work()) as MockStore["runBatch"],
    updateBookmarkTags: vi.fn(),
    updateBookmarkCategory: vi.fn(),
    setBookmarkCategory: vi.fn(async () => undefined),
    updateBookmarkField: vi.fn(),
    importBookmarks: vi.fn(),
    pinBookmark: vi.fn(),
    unpinBookmark: vi.fn(),
    markReadLater: vi.fn(),
    clearReadLater: vi.fn(),
    setReadLater: vi.fn(async () => undefined),
    archiveBookmark: vi.fn(),
    unarchiveBookmark: vi.fn(),
    markAsRead: vi.fn(),
    markAsUnread: vi.fn(),
    updateBookmarkNotes: vi.fn(),
    isLoading: false,
    isError: false,
    ...overrides,
  };
}

function renderIndex(path = "/") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    </MemoryRouter>
  );
  const result = render(<Index />, { wrapper });
  return {
    ...result,
    rerender: () => result.rerender(<Index />),
  };
}

beforeEach(() => {
  mockStore = makeStore();
  vi.mocked(usePreferences).mockReturnValue({
    showButtonLabels: true,
    viewMode: "grid",
    galleryImagesOnly: false,
    updatePreferences: vi.fn(),
  });
  vi.mocked(useUpdateCheck).mockReturnValue({
    showBanner: false,
    dismiss: vi.fn(),
    result: null,
    loading: false,
  });
});

describe("Index pagination", () => {
  it("renders page totals, page size control, and next/previous actions", () => {
    renderIndex();

    expect(screen.getByText("1-20 of 55")).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Page size" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(mockStore.goToNextPage).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
  });

  it("clears cross-page selections when the page context changes", async () => {
    const { rerender } = renderIndex();

    fireEvent.click(screen.getByRole("button", { name: /^Select$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle Bookmark 1" }));

    expect(screen.getByText("1 selected")).toBeInTheDocument();

    mockStore = makeStore({
      pagination: { total: 55, limit: 20, offset: 20, has_more: true },
      currentPage: 2,
      pageStart: 21,
      pageEnd: 40,
      canGoPreviousPage: true,
      pageSelectionKey: "page-2",
    });

    rerender();

    await waitFor(() => expect(screen.queryByText("1 selected")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /^Select$/ })).toBeInTheDocument();
  });
});

describe("Quiet operational visual system", () => {
  it("uses shared quiet tokens and provides a reduced-motion fallback", () => {
    expect(tokensCss).toContain("--color-accent: oklch(");
    expect(tokensCss).toContain("--font-display:");
    expect(indexCss).toContain('@import url("../tokens.css")');
    expect(indexCss).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("Quiet Library hierarchy", () => {
  it("keeps secondary filters behind the refinement control", () => {
    renderIndex();

    expect(screen.getByRole("button", { name: "Refine library" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Pinned filter" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Refine library" }));

    expect(screen.getByRole("combobox", { name: "Pinned filter" })).toBeInTheDocument();
  });

  it("renders compact list retrieval for the list view preference", () => {
    vi.mocked(usePreferences).mockReturnValue({
      showButtonLabels: true,
      viewMode: "list",
      galleryImagesOnly: false,
      updatePreferences: vi.fn(),
    });

    renderIndex();

    expect(screen.getByTestId("bookmark-results")).toHaveClass("flex-col");
  });

  it("renders the gallery layout and filters to bookmarks with images when images-only is on", () => {
    const updatePreferences = vi.fn();
    vi.mocked(usePreferences).mockReturnValue({
      showButtonLabels: true,
      viewMode: "gallery",
      galleryImagesOnly: true,
      updatePreferences,
    });
    const withImage = { ...makeBookmark(1), screenshot: "http://127.0.0.1:3210/media/bookmarks/bm-1/m" };
    mockStore = makeStore({ filteredBookmarks: [withImage, makeBookmark(2)] });

    renderIndex();

    expect(screen.getByTestId("bookmark-results")).toHaveClass("columns-1");
    expect(screen.getAllByTestId("gallery-card")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Show only bookmarks with images" }));
    expect(updatePreferences).toHaveBeenCalledWith({ galleryImagesOnly: false });
  });

  it("cycles from grid to gallery from the toolbar toggle", () => {
    const updatePreferences = vi.fn();
    vi.mocked(usePreferences).mockReturnValue({
      showButtonLabels: true,
      viewMode: "grid",
      galleryImagesOnly: false,
      updatePreferences,
    });
    renderIndex();
    fireEvent.click(screen.getByRole("button", { name: "Switch to gallery view" }));
    expect(updatePreferences).toHaveBeenCalledWith({ viewMode: "gallery" });
  });
});

describe("Index parity filters", () => {
  it("lets the user clear a Later filter opened from the Revisit link", async () => {
    const setReadLaterOnly = vi.fn();
    mockStore = makeStore({ setReadLaterOnly });
    const view = renderIndex("/?later=1");
    // Applied for this visit only, so it does not stick to later visits of "/".
    await waitFor(() => expect(setReadLaterOnly).toHaveBeenCalledWith(true, { persist: false }));

    mockStore = { ...mockStore, readLaterOnly: true };
    view.rerender();
    const laterChip = screen.getByText("Filtering by:").parentElement?.querySelector<HTMLElement>(".cursor-pointer");
    expect(laterChip).not.toBeNull();
    fireEvent.click(laterChip!);
    expect(setReadLaterOnly).toHaveBeenLastCalledWith(false);

    mockStore = { ...mockStore, readLaterOnly: false };
    view.rerender();
    expect(setReadLaterOnly).toHaveBeenCalledTimes(2);
  });

  it("renders dense filter controls and clears active filter badges", () => {
    mockStore = makeStore({
      readStateFilter: "unread",
      pinnedFilter: "pinned",
      openActivityFilter: "opened",
      lastOpenedRange: { from: new Date("2026-06-01T00:00:00.000Z"), to: null },
      libraryParityFilterParams: {
        read_state: "unread",
        is_pinned: true,
        opened_count_min: 1,
        last_opened_from: "2026-06-01",
      },
      setReadStateFilter: vi.fn(),
      setPinnedFilter: vi.fn(),
      setOpenActivityFilter: vi.fn(),
      setLastOpenedRange: vi.fn(),
    });

    renderIndex();

    fireEvent.click(screen.getByRole("button", { name: "Refine library" }));

    expect(screen.getByRole("combobox", { name: "Read state filter" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Pinned filter" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Opened count filter" })).toBeInTheDocument();
    expect(screen.getAllByText("Unread").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Pinned").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Opened").length).toBeGreaterThan(0);
    expect(screen.getByText("Last opened")).toBeInTheDocument();
    expect(screen.getByTestId("export-filters").textContent).toContain('"read_state":"unread"');
    expect(screen.getByTestId("export-filters").textContent).toContain('"is_pinned":true');
    expect(screen.getByTestId("export-filters").textContent).toContain('"opened_count_min":1');
    expect(screen.getByTestId("export-filters").textContent).toContain('"last_opened_from":"2026-06-01"');

    fireEvent.click(screen.getAllByText("Unread")[0]);
    expect(mockStore.setReadStateFilter).toHaveBeenCalledWith("all");
  });
});

describe("Index library view preferences", () => {
  it("applies an explicit tag route over a saved local tag preference", async () => {
    const setSelectedTag = vi.fn();
    mockStore = makeStore({
      selectedTag: "saved-tag",
      setSelectedTag,
    });

    renderIndex("/?tag=shared-tag");

    await waitFor(() => expect(setSelectedTag).toHaveBeenCalledWith("shared-tag", { persist: false }));
  });

  it("does not clear a saved local tag preference on initial load without a tag route", () => {
    const setSelectedTag = vi.fn();
    mockStore = makeStore({
      selectedTag: "saved-tag",
      setSelectedTag,
    });

    renderIndex("/");

    expect(setSelectedTag).not.toHaveBeenCalled();
  });

  it("resets saved library filters and view mode from the toolbar command", () => {
    const resetLibraryPreferences = vi.fn();
    const updatePreferences = vi.fn();
    vi.mocked(usePreferences).mockReturnValue({
      showButtonLabels: true,
      viewMode: "list",
      galleryImagesOnly: false,
      updatePreferences,
    });
    mockStore = makeStore({
      hasCustomLibraryPreferences: true,
      resetLibraryPreferences,
    });

    renderIndex();

    fireEvent.click(screen.getByRole("button", { name: "Reset library view preferences" }));

    expect(resetLibraryPreferences).toHaveBeenCalledTimes(1);
    expect(updatePreferences).toHaveBeenCalledWith({ viewMode: "list", galleryImagesOnly: false });
  });
});

describe("Index responsive header", () => {
  it("keeps the Add label out of the narrow header while preserving its accessible name", () => {
    renderIndex();

    expect(screen.getByRole("button", { name: "Add bookmark" })).toHaveTextContent("Add");
    expect(screen.getByText("Add")).toHaveClass("hidden", "sm:inline");
  });
});

describe("Index update notification banner", () => {
  it("does not render the update banner when no update is available", () => {
    renderIndex();
    expect(screen.queryByTestId("update-banner")).not.toBeInTheDocument();
  });

  it("renders the update banner when a newer version is available", () => {
    vi.mocked(useUpdateCheck).mockReturnValue({
      showBanner: true,
      dismiss: vi.fn(),
      result: {
        current_version: "1.1.0",
        update_available: true,
        source: "https://api.github.com/repos/goniszewski/grimoire/releases",
        channel: "stable",
        latest: { version: "1.1.0", tag: "v1.1.0", name: "v1.1.0", prerelease: false, published_at: "2026-07-15", url: "https://github.com/goniszewski/grimoire/releases/tag/v1.1.0" },
      },
      loading: false,
    });

    renderIndex();

    expect(screen.getByTestId("update-banner")).toBeInTheDocument();
    expect(screen.getByTestId("update-tag")).toHaveTextContent("v1.1.0");
    expect(screen.getByTestId("update-version")).toHaveTextContent("1.1.0");
  });

  it("dismisses the update banner when dismiss is clicked", () => {
    const dismiss = vi.fn();
    vi.mocked(useUpdateCheck).mockReturnValue({
      showBanner: true,
      dismiss,
      result: {
        current_version: "1.1.0",
        update_available: true,
        source: "",
        channel: "stable",
        latest: { version: "1.1.0", tag: "v1.1.0", name: "v1.1.0", prerelease: false, published_at: "2026-07-15", url: "" },
      },
      loading: false,
    });

    renderIndex();

    fireEvent.click(screen.getByTestId("dismiss-update"));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
});

describe("Index review regressions", () => {
  it("keeps the selection when Escape only closes the bulk-delete confirmation", async () => {
    renderIndex();
    fireEvent.click(screen.getByRole("button", { name: /^Select$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle Bookmark 1" }));
    fireEvent.click(screen.getByRole("button", { name: /Delete \(1\)/ }));
    const dialog = await screen.findByRole("alertdialog");

    fireEvent.keyDown(dialog, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByText("1 selected")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("1 selected")).not.toBeInTheDocument());
  });

  it("reports bulk move failures instead of claiming success", async () => {
    const { toast } = await import("@/hooks/use-toast");
    const setBookmarkCategory = vi.fn(async (id: string) => {
      if (id === "bm-2") throw new Error("Daemon offline");
    });
    mockStore = makeStore({
      setBookmarkCategory,
      categories: [{ id: "cat-1", name: "Reading", count: 0, parentId: null, depth: 0 }],
    });
    renderIndex();
    fireEvent.click(screen.getByRole("button", { name: /^Select$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle Bookmark 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle Bookmark 2" }));

    fireEvent.keyDown(screen.getByRole("combobox", { name: "" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /Reading/ }));

    await waitFor(() => expect(setBookmarkCategory).toHaveBeenCalledTimes(2));
    // Both moves run inside one batch, so the library refreshes once, not per bookmark.
    expect(mockStore.runBatch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Moved 1 of 2 bookmarks to "Reading"',
      variant: "destructive",
    })));
  });

  it("opens the add dialog with plain n outside text fields", () => {
    renderIndex();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search bookmarks" }), { key: "n" });
    expect(screen.queryByTestId("add-dialog")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "n" });
    expect(screen.getByTestId("add-dialog")).toBeInTheDocument();
  });

  it("does not treat plain n on a focused button or select trigger as the add shortcut", () => {
    renderIndex();
    fireEvent.keyDown(screen.getByRole("button", { name: /^Select$/ }), { key: "n" });
    fireEvent.keyDown(screen.getAllByRole("combobox")[0], { key: "n" });
    expect(screen.queryByTestId("add-dialog")).not.toBeInTheDocument();
  });

  it("keeps the selection for an Escape another component already handled", () => {
    renderIndex();
    fireEvent.click(screen.getByRole("button", { name: /^Select$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle Bookmark 1" }));
    // e.g. a Radix layer that dismissed itself and is already gone from the DOM.
    const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    handled.preventDefault();
    act(() => { window.dispatchEvent(handled); });
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("keeps the narrow-screen menu non-modal so the dialogs it opens cannot leave the page inert", async () => {
    renderIndex();
    fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
    await screen.findByRole("menuitem", { name: /Import bookmarks/ });
    expect(document.body.style.pointerEvents).not.toBe("none");
  });

  it("offers Import and Preferences from the narrow-screen menu", async () => {
    renderIndex();
    const trigger = screen.getByRole("button", { name: "More actions" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(await screen.findByRole("menuitem", { name: /Import bookmarks/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Preferences/ })).toBeInTheDocument();
  });

  it("removes ?tag= from the URL when the route tag chip is cleared", async () => {
    const toggleTag = vi.fn();
    mockStore = makeStore({ selectedTag: "js", selectedTags: ["js"], toggleTag, setSelectedTag: vi.fn() });
    const LocationProbe = () => <output data-testid="location">{useLocation().search}</output>;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter initialEntries={["/?tag=js"]}>
        <QueryClientProvider client={queryClient}>
          <Index />
          <LocationProbe />
        </QueryClientProvider>
      </MemoryRouter>
    );
    expect(screen.getByTestId("location")).toHaveTextContent("?tag=js");

    fireEvent.click(screen.getByRole("button", { name: "Remove filter #js" }));

    expect(toggleTag).toHaveBeenCalledWith("js");
    await waitFor(() => expect(screen.getByTestId("location")).toBeEmptyDOMElement());
  });
});
