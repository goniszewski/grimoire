import { useState, useEffect, useCallback, useRef, useMemo, lazy, Suspense } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAppLock } from "@/hooks/use-app-lock";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/AppSidebar";
import { SearchBar } from "@/components/SearchBar";
import { BookmarkCard } from "@/components/BookmarkCard";
import { BookmarkGalleryCard } from "@/components/BookmarkGalleryCard";
import { PipelineStatusBatchProvider } from "@/components/PipelineBadge";
import { AddBookmarkDialog } from "@/components/AddBookmarkDialog";
import { LIBRARY_PAGE_SIZE_OPTIONS, SortOption, useBookmarks, useRelatedBookmarks } from "@/hooks/use-bookmarks";
import { useDaemonStatus } from "@/hooks/use-daemon-status";
import { DaemonOfflineBanner } from "@/components/DaemonOfflineBanner";
import { DegradedModeBanner } from "@/components/DegradedModeBanner";
import { UpdateAvailableBanner } from "@/components/UpdateAvailableBanner";
import { GuidedTour } from "@/components/GuidedTour";
import { useUpdateCheck } from "@/hooks/use-update-check";
import { useSettings } from "@/hooks/use-settings";
import { KeyboardShortcuts } from "@/components/KeyboardShortcuts";
import { ThemeToggle } from "@/components/ThemeToggle";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { ExportMenu } from "@/components/ExportMenu";
import { usePreferences } from "@/hooks/use-preferences";
import { UIBookmark as Bookmark, apiBookmarkToUI } from "@/hooks/use-bookmarks";
import { useShareLink } from "@/hooks/use-share-link";
import type { SharePrefill } from "@/lib/share-link";
import type { ApiBookmark } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ToastAction } from "@/components/ui/toast";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Plus, Upload, X, MoreVertical, BookmarkIcon, List, LayoutGrid, GalleryVertical, ImageIcon, ArrowUpDown, CheckSquare, Trash2, XCircle, FolderInput, Settings, BookmarkCheck, BookmarkX, ChevronLeft, ChevronRight, Eye, MousePointerClick, Pin, RotateCcw } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRevisitState, loadDemoData } from "@/lib/api";
import { isDemoMode } from "@/demo/enabled";
import { DemoInstallPrompt } from "@/components/DemoInstallPrompt";

// Dialogs only needed after user interaction load on demand, keeping markdown
// rendering, the import wizard, cmdk and the drawer out of the initial bundle.
const BookmarkDetail = lazy(() => import("@/components/BookmarkDetail").then((m) => ({ default: m.BookmarkDetail })));
const ImportDialog = lazy(() => import("@/components/ImportDialog").then((m) => ({ default: m.ImportDialog })));
const AIPalette = lazy(() => import("@/components/AIPalette").then((m) => ({ default: m.AIPalette })));
const PreferencesDialog = lazy(() => import("@/components/PreferencesDialog").then((m) => ({ default: m.PreferencesDialog })));

function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.tagName !== "string") return false;
  return element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.tagName === "SELECT" || element.isContentEditable;
}

const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]';

/** True while a modal dialog, alert dialog, menu or listbox is open. */
function hasOpenOverlay(): boolean {
  return !!document.querySelector(OVERLAY_SELECTOR);
}

// Focusable controls that own their keys: a letter typed there is not a page shortcut.
const INTERACTIVE_SELECTOR = [
  "a[href]", "button", "input", "textarea", "select", "summary", "[contenteditable]:not([contenteditable='false'])",
  "[role='button']", "[role='combobox']", "[role='checkbox']", "[role='switch']", "[role='radio']",
  "[role='tab']", "[role='menuitem']", "[role='option']", "[role='slider']", "[role='spinbutton']",
  "[role='textbox']", "[role='link']", "[role='gridcell']", "[role='treeitem']",
].join(", ");

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (isEditableTarget(target)) return true;
  return target instanceof Element && target !== document.body && !!target.closest(INTERACTIVE_SELECTOR);
}

/**
 * Escape that already belongs to something else. Radix dismissable layers (dialogs,
 * drawers, menus, selects, popovers) call preventDefault on the Escape they consume,
 * and fields use Escape to cancel an edit, so neither may also clear the selection.
 */
function isEscapeHandledElsewhere(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || isEditableTarget(e.target)) return true;
  if (e.target instanceof Element && e.target.closest(OVERLAY_SELECTOR)) return true;
  return hasOpenOverlay();
}

const Index = () => {
  const store = useBookmarks();
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const { online, isChecking: daemonChecking } = useDaemonStatus();
  const [selectedBookmark, setSelectedBookmark] = useState<Bookmark | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [sharePrefill, setSharePrefill] = useState<SharePrefill | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [installPromptOpen, setInstallPromptOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [laterInviteDismissed, setLaterInviteDismissed] = useState(false);
  const [refineOpen, setRefineOpen] = useState(false);
  const lastPageSelectionKey = useRef(store.pageSelectionKey);
  const routeTagFilterActive = useRef(false);
  const routeLaterFilterActive = useRef(false);
  // Lazy dialogs mount on first use so their chunks are not fetched up front.
  const [importMounted, setImportMounted] = useState(false);
  const [paletteMounted, setPaletteMounted] = useState(false);
  const [prefsMounted, setPrefsMounted] = useState(false);
  const { showButtonLabels, viewMode, galleryImagesOnly, updatePreferences } = usePreferences();
  const appLock = useAppLock();
  const { aiEnabled, isLoading: settingsLoading } = useSettings();
  const { showBanner: updateAvailable, dismiss: dismissUpdateBanner, result: updateCheckResult } = useUpdateCheck();
  const requestedTag = searchParams.get("tag");
  const requestedLater = searchParams.get("later") === "1";
  const { data: revisitState } = useQuery({
    queryKey: ["revisit"], queryFn: getRevisitState, enabled: !isDemoMode,
  });
  const { addBookmark, setSelectedTag, setReadLaterOnly, readLaterOnly } = store;

  const handleAddOpenChange = useCallback((open: boolean) => {
    setAddOpen(open);
    if (!open) setSharePrefill(null);
  }, []);

  // AppLockProvider unmounts the routes while locked, so the page only runs unlocked.
  useShareLink({
    enabled: true,
    onAdd: (prefill) => {
      if (isDemoMode) {
        setInstallPromptOpen(true);
        return;
      }
      setSharePrefill(prefill);
      setAddOpen(true);
    },
    onEditExisting: (existing) => {
      setDetailOpen(true);
      setSelectedBookmark(apiBookmarkToUI(existing, store.categories));
      toast({ title: "Already saved", description: "Opened the existing bookmark so you can edit it." });
    },
  });

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  const setLaterFilter = (enabled: boolean) => {
    if (!enabled && requestedLater) {
      routeLaterFilterActive.current = false;
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.delete("later");
        return next;
      }, { replace: true });
    }
    setReadLaterOnly(enabled);
  };

  // ?later=1 (Revisit's "Browse all") applies Later for this visit only, like ?tag=.
  useEffect(() => {
    if (requestedLater) {
      routeLaterFilterActive.current = true;
      setReadLaterOnly(true, { persist: false });
      return;
    }
    if (routeLaterFilterActive.current) {
      routeLaterFilterActive.current = false;
      setReadLaterOnly(false, { persist: false });
    }
  }, [requestedLater, setReadLaterOnly]);

  useEffect(() => {
    if (lastPageSelectionKey.current === store.pageSelectionKey) return;
    lastPageSelectionKey.current = store.pageSelectionKey;
    exitSelectionMode();
  }, [store.pageSelectionKey, exitSelectionMode]);

  useEffect(() => {
    const nextRouteTag = requestedTag?.trim() || null;
    if (nextRouteTag) {
      routeTagFilterActive.current = true;
      setSelectedTag(nextRouteTag, { persist: false });
      return;
    }

    if (routeTagFilterActive.current) {
      routeTagFilterActive.current = false;
      setSelectedTag(null, { persist: false });
    }
  }, [requestedTag, setSelectedTag]);

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Browsers reserve Cmd/Ctrl+N in normal tabs, so plain "n" (outside fields and
      // dialogs) is the primary shortcut; Cmd/Ctrl+N still works where delivered.
      const plainN = e.key === "n" && !e.metaKey && !e.ctrlKey && !e.altKey
        && !isInteractiveTarget(e.target) && !hasOpenOverlay();
      if (plainN || ((e.metaKey || e.ctrlKey) && e.key === "n")) {
        e.preventDefault();
        if (isDemoMode) setInstallPromptOpen(true);
        else setAddOpen(true);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setPaletteMounted(true);
        setPaletteOpen(true);
      }
      // Escape that closed a dialog, menu or select must not also drop the selection.
      if (e.key === "Escape" && selectionMode && !isEscapeHandledElsewhere(e)) {
        exitSelectionMode();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectionMode, exitSelectionMode]);

  // Global paste handler — auto-add valid URLs
  useEffect(() => {
    const handler = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) return;
      const text = e.clipboardData?.getData("text/plain")?.trim();
      if (!text) return;
      try {
        const url = new URL(text);
        if (url.protocol === "http:" || url.protocol === "https:") {
          if (url.username || url.password) return;
          e.preventDefault();
          if (isDemoMode) {
            setInstallPromptOpen(true);
            return;
          }
          void addBookmark(text)
            .then(() => {
              toast({ title: "Bookmark added", description: text });
            })
            .catch((err) => {
              toast({
                title: "Could not add bookmark",
                description: err instanceof Error ? err.message : "Unknown error",
                variant: "destructive",
              });
            });
        }
      } catch {
        // Ignore pasted text that is not a URL.
      }
    };
    window.addEventListener("paste", handler);
    return () => window.removeEventListener("paste", handler);
  }, [addBookmark]);

  const { filteredBookmarks: visibleBookmarks, bookmarks: loadedBookmarks, deleteBookmark, restoreBookmark } = store;
  const handleDelete = useCallback((id: string) => {
    const deleted = visibleBookmarks.find((b) => b.id === id)
      ?? loadedBookmarks.find((b) => b.id === id);
    void deleteBookmark(id)
      .then(() => {
        if (deleted) {
          toast({
            title: "Bookmark deleted",
            description: deleted.title,
            action: (
              <ToastAction altText="Undo delete" onClick={() => void restoreBookmark(deleted.id)}>
                Undo
              </ToastAction>
            ),
          });
        }
      })
      .catch((err) => {
        toast({
          title: "Could not delete bookmark",
          description: err instanceof Error ? err.message : "Unknown error",
          variant: "destructive",
        });
      });
  }, [visibleBookmarks, loadedBookmarks, deleteBookmark, restoreBookmark]);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const galleryBookmarks = useMemo(
    () => (galleryImagesOnly ? store.filteredBookmarks.filter((b) => !!b.screenshot) : store.filteredBookmarks),
    [galleryImagesOnly, store.filteredBookmarks],
  );

  // Ids of the cards currently rendered — polled as one batch request instead of
  // one pipeline-status request per card (see PipelineStatusBatchProvider).
  const badgeIds = useMemo(
    () => (viewMode === "gallery" ? galleryBookmarks : store.filteredBookmarks).map((b) => b.id),
    [viewMode, galleryBookmarks, store.filteredBookmarks],
  );

  // Select only what is visible: in gallery "Images only" mode, hidden bookmarks must not be bulk-acted on.
  const selectAll = useCallback(() => {
    const visible = viewMode === "gallery" ? galleryBookmarks : store.filteredBookmarks;
    setSelectedIds(new Set(visible.map((b) => b.id)));
  }, [viewMode, galleryBookmarks, store.filteredBookmarks]);

  const handleBulkDelete = useCallback(() => {
    const ids = [...selectedIds];
    const deletedBookmarks = ids.map(
      (id) => store.filteredBookmarks.find((b) => b.id === id) ?? store.bookmarks.find((b) => b.id === id) ?? null
    );

    void store.runBatch(() => Promise.allSettled(ids.map((id) => store.deleteBookmark(id)))).then((results) => {
      const succeeded = results.flatMap((result, index) => {
        if (result.status !== "fulfilled") return [];
        const bookmark = deletedBookmarks[index];
        return bookmark ? [bookmark] : [];
      });
      const failed = results.filter((result) => result.status === "rejected");

      if (succeeded.length === 0) {
        const firstError = failed[0]?.status === "rejected" ? failed[0].reason : undefined;
        toast({
          title: "Could not delete bookmarks",
          description: firstError instanceof Error ? firstError.message : "Unknown error",
          variant: "destructive",
        });
        return;
      }

      const count = succeeded.length;
      toast({
        title:
          failed.length > 0
            ? `Deleted ${count} of ${ids.length} bookmarks`
            : `${count} bookmark${count !== 1 ? "s" : ""} deleted`,
        description: failed.length > 0 ? `${failed.length} could not be deleted` : undefined,
        action: (
          <ToastAction
            altText="Undo delete"
            onClick={() => void store.runBatch(() => Promise.allSettled(succeeded.map((b) => store.restoreBookmark(b.id))))}
          >
            Undo
          </ToastAction>
        ),
      });
      exitSelectionMode();
      setBulkDeleteOpen(false);
    });
  }, [selectedIds, store, exitSelectionMode]);

  const handleBulkMoveCategory = useCallback((categoryId: string) => {
    const category = store.categories.find((c) => c.id === categoryId);
    const name = category?.name ?? categoryId;
    const ids = [...selectedIds];
    void store.runBatch(() => Promise.allSettled(ids.map((id) => store.setBookmarkCategory(id, categoryId)))).then((results) => {
      const failed = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      const moved = ids.length - failed.length;
      if (moved === 0) {
        const reason = failed[0]?.reason;
        toast({
          title: "Could not move bookmarks",
          description: reason instanceof Error ? reason.message : "Unknown error",
          variant: "destructive",
        });
        return;
      }
      toast({
        title: failed.length > 0
          ? `Moved ${moved} of ${ids.length} bookmarks to "${name}"`
          : `Moved ${moved} bookmark${moved !== 1 ? "s" : ""} to "${name}"`,
        description: failed.length > 0 ? `${failed.length} could not be moved` : undefined,
        variant: failed.length > 0 ? "destructive" : undefined,
      });
      exitSelectionMode();
    });
  }, [selectedIds, store, exitSelectionMode]);

  const handleBulkReadLater = useCallback((readLater: boolean) => {
    const ids = [...selectedIds];
    void store.runBatch(() => Promise.allSettled(ids.map((id) => store.setReadLater(id, readLater)))).then((results) => {
      const failed = results.filter((result) => result.status === "rejected").length;
      const done = ids.length - failed;
      if (done === 0) {
        toast({ title: "Could not update Later", variant: "destructive" });
        return;
      }
      toast({
        title: readLater
          ? `Added ${done} bookmark${done !== 1 ? "s" : ""} to Later`
          : `Removed ${done} bookmark${done !== 1 ? "s" : ""} from Later`,
        description: failed > 0 ? `${failed} could not be updated` : undefined,
        variant: failed > 0 ? "destructive" : undefined,
      });
      exitSelectionMode();
    });
  }, [selectedIds, store, exitSelectionMode]);

  const handleResetLibraryViewPreferences = useCallback(() => {
    store.resetLibraryPreferences();
    updatePreferences({ viewMode: "list", galleryImagesOnly: false });
    toast({ title: "Library view reset" });
  }, [store, updatePreferences]);

  const nextViewMode = viewMode === "list" ? "grid" : viewMode === "grid" ? "gallery" : "list";

  const openImport = useCallback(() => {
    if (isDemoMode) {
      setInstallPromptOpen(true);
      return;
    }
    setImportMounted(true);
    setImportOpen(true);
  }, []);

  const openPreferences = useCallback(() => {
    setPrefsMounted(true);
    setPrefsOpen(true);
  }, []);

  const handleOpenDetail = useCallback((bookmark: Bookmark) => {
    setSelectedBookmark(bookmark);
    setDetailOpen(true);
  }, []);

  useEffect(() => {
    if (!selectedBookmark) return;
    const latest = store.bookmarks.find((bookmark) => bookmark.id === selectedBookmark.id);
    if (latest && latest !== selectedBookmark) setSelectedBookmark(latest);
  }, [selectedBookmark, store.bookmarks]);

  const handlePaletteSelectBookmark = useCallback((bm: ApiBookmark) => {
    handleOpenDetail(apiBookmarkToUI(bm, store.categories));
  }, [handleOpenDetail, store.categories]);

  const relatedBookmarks = useRelatedBookmarks(selectedBookmark?.id);

  const activeFilters = [
    store.selectedCategory && { label: store.selectedCategory, clear: () => store.setSelectedCategory(null) },
    store.selectedDomain && { label: store.selectedDomain, clear: () => store.setSelectedDomain(null) },
    ...(store.selectedTags ?? (store.selectedTag ? [store.selectedTag] : [])).map((tag) => ({
      label: `#${tag}`,
      clear: () => {
        // A tag applied from ?tag= must leave the URL too, or a reload re-applies it.
        if (routeTagFilterActive.current && requestedTag?.trim() === tag) {
          routeTagFilterActive.current = false;
          setSearchParams((current) => {
            const next = new URLSearchParams(current);
            next.delete("tag");
            return next;
          }, { replace: true });
        }
        if (store.toggleTag) store.toggleTag(tag);
        else store.setSelectedTag(null);
      },
    })),
    store.readLaterOnly && { label: "Later", clear: () => setLaterFilter(false) },
    store.readStateFilter !== "all" && {
      label: store.readStateFilter === "read" ? "Read" : "Unread",
      clear: () => store.setReadStateFilter("all"),
    },
    store.pinnedFilter !== "all" && {
      label: store.pinnedFilter === "pinned" ? "Pinned" : "Unpinned",
      clear: () => store.setPinnedFilter("all"),
    },
    store.openActivityFilter !== "all" && {
      label: store.openActivityFilter === "unopened"
        ? "Unopened"
        : store.openActivityFilter === "opened-2-plus"
          ? "Opened 2+"
          : "Opened",
      clear: () => store.setOpenActivityFilter("all"),
    },
    (store.lastOpenedRange.from || store.lastOpenedRange.to) && {
      label: "Last opened",
      clear: () => store.setLastOpenedRange({ from: null, to: null }),
    },
    (store.dateRange.from || store.dateRange.to) && {
      label: "Saved date",
      clear: () => store.setDateRange({ from: null, to: null }),
    },
  ].filter(Boolean) as { label: string; clear: () => void }[];
  const totalResults = store.pagination.total;
  const pageSummary = totalResults === 0
    ? "0 results"
    : `${store.pageStart}-${store.pageEnd} of ${totalResults}`;
  const isRecoveringPage = totalResults > 0 && store.filteredBookmarks.length === 0 && store.pagination.offset > 0;
  const hasLibraryContext =
    !!store.searchQuery ||
    !!store.selectedCategory ||
    !!store.selectedTag ||
    !!store.selectedDomain ||
    !!store.readLaterOnly ||
    store.readStateFilter !== "all" ||
    store.pinnedFilter !== "all" ||
    store.openActivityFilter !== "all" ||
    !!store.lastOpenedRange.from ||
    !!store.lastOpenedRange.to ||
    !!store.dateRange.from ||
    !!store.dateRange.to;
  const hasCustomLibraryView = store.hasCustomLibraryPreferences || viewMode !== "list" || galleryImagesOnly;

  return (
    <SidebarProvider>
      <div className="min-h-screen flex w-full">
        <AppSidebar
          categories={store.categories}
          categoriesLoading={store.categoriesLoading}
          categoriesError={store.categoriesError}
          tags={store.tags}
          tagsTotal={store.tagsTotal}
          domains={store.domains}
          domainsTotal={store.domainsTotal}
          selectedCategory={store.selectedCategory}
          selectedCategoryId={store.selectedCategoryId}
          selectedTag={store.selectedTag}
          selectedTags={store.selectedTags}
          selectedDomain={store.selectedDomain}
          onSelectCategory={store.setSelectedCategory}
          onSelectTag={store.setSelectedTag}
          onToggleTag={store.toggleTag}
          onSelectDomain={store.setSelectedDomain}
          totalCount={totalResults}
        />

        <div className="flex-1 flex flex-col min-w-0">
          <DaemonOfflineBanner online={online} loading={daemonChecking} />
          {!isDemoMode && !settingsLoading && <DegradedModeBanner aiEnabled={aiEnabled} />}
          {updateAvailable && updateCheckResult?.latest?.tag && updateCheckResult?.current_version && (
            <UpdateAvailableBanner
              latestTag={updateCheckResult.latest.tag}
              currentVersion={updateCheckResult.current_version}
              onDismiss={dismissUpdateBanner}
            />
          )}
          <GuidedTour />
          {/* Header */}
          <header className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background/80 px-3 py-3 backdrop-blur-sm sm:gap-3 sm:px-4">
            <SidebarTrigger className="shrink-0" />
            <div className="min-w-0 flex-1">
              <SearchBar
                value={store.searchQuery}
                onChange={store.setSearchQuery}
                searchMode={store.searchMode}
                onSearchModeChange={store.setSearchMode}
              />
            </div>
            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              <div className="hidden sm:block">
                <ThemeToggle />
              </div>
              <ExportMenu
                showLabel={showButtonLabels}
                filters={{
                  ...(store.tagFilterParam ?? { tag: store.selectedTag ?? undefined }),
                  category_id: store.selectedCategoryId ?? undefined,
                  category: store.selectedCategory ?? undefined,
                  domain: store.selectedDomain ?? undefined,
                  ...store.dateFilterParams,
                  read_later: store.readLaterOnly ? true : undefined,
                  ...store.libraryParityFilterParams,
                }}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={openImport}
                className="hidden sm:flex"
                aria-label={isDemoMode ? "Import requires installing Grimoire" : "Import bookmarks"}
              >
                <Upload className="h-3.5 w-3.5" />
                {showButtonLabels && <span className="ml-1.5">Import</span>}
              </Button>
              <Button
                size="sm"
                aria-label={isDemoMode ? "Adding bookmarks requires installing Grimoire" : "Add bookmark"}
                onClick={() => isDemoMode ? setInstallPromptOpen(true) : setAddOpen(true)}
              >
                <Plus className="h-3.5 w-3.5" />
                {showButtonLabels && <span className="ml-1.5 hidden sm:inline">Add</span>}
              </Button>
              <Button variant="ghost" size="icon" className="hidden h-8 w-8 sm:inline-flex" aria-label="Preferences" onClick={openPreferences}>
                <Settings className="h-4 w-4" />
              </Button>
              {/* Narrow screens: Import and Preferences (incl. App Lock) live in this menu.
                  Non-modal: its items open modal dialogs, and a modal menu closing while a
                  dialog opens can leave pointer-events:none stuck on <body>. */}
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-8 w-8 sm:hidden" aria-label="More actions">
                    <MoreVertical className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={openImport}>
                    <Upload className="mr-2 h-3.5 w-3.5" />
                    Import bookmarks
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={openPreferences}>
                    <Settings className="mr-2 h-3.5 w-3.5" />
                    Preferences
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          {/* Main content */}
          <main className="flex-1 p-4 sm:p-6">
            {!isDemoMode && !laterInviteDismissed && !!revisitState?.data.total && !store.searchQuery && (
              <section className="relative mb-5 flex flex-col gap-3 rounded-lg border bg-card p-4 pr-10 sm:flex-row sm:items-center sm:justify-between" aria-label="Later">
                <div>
                  <p className="text-sm font-semibold">{revisitState.data.round && !revisitState.data.round.completed ? "Continue your round" : "Something you saved for later"}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{revisitState.data.total} in Later · {revisitState.data.eligible} available now</p>
                </div>
                <Button asChild size="sm"><Link to="/later">{revisitState.data.round && !revisitState.data.round.completed ? "Continue Revisit" : "Revisit 5 bookmarks"}</Link></Button>
                <Button variant="ghost" size="icon" className="absolute right-1 top-1 h-8 w-8" aria-label="Dismiss Later invitation" onClick={() => setLaterInviteDismissed(true)}><X className="h-4 w-4" /></Button>
              </section>
            )}
            {/* Active filters */}
            {activeFilters.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 mb-4">
                <span className="text-xs text-muted-foreground">Filtering by:</span>
                {activeFilters.map((f) => (
                  <button
                    key={f.label}
                    type="button"
                    aria-label={`Remove filter ${f.label}`}
                    className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={f.clear}
                  >
                    <Badge variant="secondary" className="text-xs font-mono cursor-pointer gap-1">
                      {f.label}
                      <X className="h-3 w-3" />
                    </Badge>
                  </button>
                ))}
                {(store.selectedTags?.length ?? 0) > 1 && store.setTagMatch && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    aria-label={`Tag match: ${store.tagMatch === "any" ? "any tag" : "all tags"}. Click to switch.`}
                    onClick={() => store.setTagMatch(store.tagMatch === "any" ? "all" : "any")}
                  >
                    Match {store.tagMatch === "any" ? "any" : "all"}
                  </Button>
                )}
              </div>
            )}

            <div className="mb-4 flex flex-col gap-3 border-b border-border/70 pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <p className="text-xs text-muted-foreground font-mono tabular-nums">
                  {totalResults} result{totalResults !== 1 ? "s" : ""}
                  {store.isFetchingPage && <span className="ml-2">Updating...</span>}
                </p>
                {selectionMode && selectedIds.size > 0 && (
                  <Badge variant="secondary" className="text-xs font-mono">
                    {selectedIds.size} selected
                  </Badge>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                {selectionMode ? (
                  <>
                    <Button variant="outline" size="sm" onClick={selectAll} className="text-xs h-7">
                      Select all
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-xs h-7"
                      disabled={selectedIds.size === 0}
                      onClick={() => handleBulkReadLater(true)}
                    >
                      <BookmarkCheck className="h-3 w-3 mr-1.5" />
                      Add to Later
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-xs h-7"
                      disabled={selectedIds.size === 0}
                      onClick={() => handleBulkReadLater(false)}
                    >
                      <BookmarkX className="h-3 w-3 mr-1.5" />
                      Remove from Later
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      className="text-xs h-7"
                      disabled={selectedIds.size === 0}
                      onClick={() => setBulkDeleteOpen(true)}
                    >
                      <Trash2 className="h-3 w-3 mr-1.5" />
                      Delete ({selectedIds.size})
                    </Button>
                    <Select
                      value=""
                      onValueChange={handleBulkMoveCategory}
                      disabled={selectedIds.size === 0}
                    >
                      <SelectTrigger className="h-7 w-[160px] text-xs font-mono">
                        <FolderInput className="h-3 w-3 mr-1.5 shrink-0" />
                        <span>Move to…</span>
                      </SelectTrigger>
                      <SelectContent>
                        {store.categories.map((c) => (
                          <SelectItem key={c.id} value={c.id} className="text-xs">
                            {c.name} ({c.count})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button variant="ghost" size="sm" onClick={exitSelectionMode} className="text-xs h-7">
                      <XCircle className="h-3 w-3 mr-1.5" />
                      Cancel
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant={refineOpen || activeFilters.length > 0 ? "secondary" : "outline"}
                      size="sm"
                      onClick={() => setRefineOpen((open) => !open)}
                      className="h-8 text-xs"
                      aria-expanded={refineOpen}
                      aria-controls="library-refinements"
                    >
                      <Settings className="h-3.5 w-3.5" />
                      <span>Refine library</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs"
                      aria-label={`Switch to ${nextViewMode} view`}
                      onClick={() => updatePreferences({ viewMode: nextViewMode })}
                    >
                      {viewMode === "list" ? <List className="h-3.5 w-3.5" /> : viewMode === "grid" ? <LayoutGrid className="h-3.5 w-3.5" /> : <GalleryVertical className="h-3.5 w-3.5" />}
                      <span className="hidden sm:inline">{viewMode === "list" ? "List" : viewMode === "grid" ? "Grid" : "Gallery"}</span>
                    </Button>
                    {viewMode === "gallery" && (
                      <Button
                        variant={galleryImagesOnly ? "secondary" : "ghost"}
                        size="sm"
                        className="h-8 px-2 text-xs"
                        aria-pressed={galleryImagesOnly}
                        aria-label="Show only bookmarks with images"
                        onClick={() => updatePreferences({ galleryImagesOnly: !galleryImagesOnly })}
                      >
                        <ImageIcon className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Images only</span>
                      </Button>
                    )}
                    {store.filteredBookmarks.length > 0 && (
                      <Button variant="outline" size="sm" onClick={() => setSelectionMode(true)} className="h-8 text-xs">
                        <CheckSquare className="h-3 w-3" />
                        {showButtonLabels && <span className="ml-1.5">Select</span>}
                      </Button>
                    )}
                    <Select value={store.sortBy} onValueChange={(v) => store.setSortBy(v as SortOption)}>
                      <SelectTrigger className={`h-8 text-xs font-mono ${showButtonLabels ? 'w-[140px]' : 'w-[40px]'}`}>
                        <ArrowUpDown className="h-3 w-3 shrink-0" />
                        {showButtonLabels && <SelectValue />}
                      </SelectTrigger>
                      <SelectContent>
                        {store.searchQuery.trim() && <SelectItem value="relevance" className="text-xs">Relevance</SelectItem>}
                        <SelectItem value="newest" className="text-xs">Newest first</SelectItem>
                        <SelectItem value="oldest" className="text-xs">Oldest first</SelectItem>
                        <SelectItem value="updated-newest" className="text-xs">Updated newest</SelectItem>
                        <SelectItem value="updated-oldest" className="text-xs">Updated oldest</SelectItem>
                        <SelectItem value="title-az" className="text-xs">Title A→Z</SelectItem>
                        <SelectItem value="title-za" className="text-xs">Title Z→A</SelectItem>
                        <SelectItem value="domain-az" className="text-xs">Domain A→Z</SelectItem>
                        <SelectItem value="domain-za" className="text-xs">Domain Z→A</SelectItem>
                        <SelectItem value="most-opened" className="text-xs">Most opened</SelectItem>
                        <SelectItem value="least-opened" className="text-xs">Least opened</SelectItem>
                        <SelectItem value="last-opened-newest" className="text-xs">Last opened newest</SelectItem>
                        <SelectItem value="last-opened-oldest" className="text-xs">Last opened oldest</SelectItem>
                      </SelectContent>
                    </Select>
                    {hasCustomLibraryView && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleResetLibraryViewPreferences}
                        className="text-xs h-7"
                        aria-label="Reset library view preferences"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {showButtonLabels && <span className="ml-1.5">Reset view</span>}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>

            {!selectionMode && refineOpen && (
              <section
                id="library-refinements"
                aria-label="Library refinements"
                className="mb-5 grid gap-2 rounded-lg border border-border/70 bg-card/40 p-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
              >
                <DateRangeFilter
                  from={store.dateRange.from}
                  to={store.dateRange.to}
                  onChange={store.setDateRange}
                  showLabel={true}
                  label="Saved date"
                  ariaLabel="Saved date filter"
                />
                <Select value={store.readStateFilter} onValueChange={(v) => store.setReadStateFilter(v as typeof store.readStateFilter)}>
                  <SelectTrigger aria-label="Read state filter" className={`h-9 w-full text-xs font-mono ${store.readStateFilter !== "all" ? "border-primary/50 text-primary" : ""}`}>
                    <Eye className="h-3 w-3 shrink-0" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all" className="text-xs">All reads</SelectItem>
                    <SelectItem value="unread" className="text-xs">Unread</SelectItem>
                    <SelectItem value="read" className="text-xs">Read</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={store.pinnedFilter} onValueChange={(v) => store.setPinnedFilter(v as typeof store.pinnedFilter)}>
                  <SelectTrigger aria-label="Pinned filter" className={`h-9 w-full text-xs font-mono ${store.pinnedFilter !== "all" ? "border-primary/50 text-primary" : ""}`}>
                    <Pin className="h-3 w-3 shrink-0" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all" className="text-xs">All pins</SelectItem>
                    <SelectItem value="pinned" className="text-xs">Pinned</SelectItem>
                    <SelectItem value="unpinned" className="text-xs">Unpinned</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={store.openActivityFilter} onValueChange={(v) => store.setOpenActivityFilter(v as typeof store.openActivityFilter)}>
                  <SelectTrigger aria-label="Opened count filter" className={`h-9 w-full text-xs font-mono ${store.openActivityFilter !== "all" ? "border-primary/50 text-primary" : ""}`}>
                    <MousePointerClick className="h-3 w-3 shrink-0" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all" className="text-xs">All opens</SelectItem>
                    <SelectItem value="unopened" className="text-xs">Unopened</SelectItem>
                    <SelectItem value="opened" className="text-xs">Opened</SelectItem>
                    <SelectItem value="opened-2-plus" className="text-xs">Opened 2+</SelectItem>
                  </SelectContent>
                </Select>
                <DateRangeFilter
                  from={store.lastOpenedRange.from}
                  to={store.lastOpenedRange.to}
                  onChange={store.setLastOpenedRange}
                  showLabel={true}
                  label="Last opened"
                  ariaLabel="Last opened date filter"
                />
                <Button
                  variant={store.readLaterOnly ? "secondary" : "outline"}
                  size="sm"
                  onClick={() => setLaterFilter(!store.readLaterOnly)}
                  className="h-9 justify-start text-xs"
                  aria-pressed={store.readLaterOnly}
                >
                  <BookmarkCheck className="h-3 w-3" />
                  <span>Later</span>
                </Button>
              </section>
            )}

            {/* Bookmark grid */}
            <PipelineStatusBatchProvider ids={badgeIds}>
            {store.isLoading ? (
              <div className="rounded-lg border px-4 py-12 text-center text-sm text-muted-foreground">
                Loading bookmarks...
              </div>
            ) : store.isError ? (
              <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-4 text-sm text-destructive">
                <span>Bookmarks unavailable</span>
                {store.canGoPreviousPage && (
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={store.goToPreviousPage}>
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Previous page
                  </Button>
                )}
              </div>
            ) : isRecoveringPage ? (
              <div className="rounded-lg border px-4 py-12 text-center text-sm text-muted-foreground">
                Loading a valid page...
              </div>
            ) : store.filteredBookmarks.length > 0 ? (
              viewMode === "gallery" ? (
                galleryBookmarks.length > 0 ? (
                  <div data-testid="bookmark-results" className="columns-1 gap-3 sm:columns-2 lg:columns-3 xl:columns-4">
                    {galleryBookmarks.map((bookmark) => (
                      <BookmarkGalleryCard
                        key={bookmark.id}
                        bookmark={bookmark}
                        onClick={handleOpenDetail}
                        selectionMode={selectionMode}
                        selected={selectedIds.has(bookmark.id)}
                        onToggleSelect={toggleSelect}
                      />
                    ))}
                  </div>
                ) : (
                  <div data-testid="gallery-empty" className="rounded-lg border px-4 py-12 text-center text-sm text-muted-foreground">
                    No bookmarks on this page have images yet. Turn off "Images only" to see them all.
                  </div>
                )
              ) : (
              <div data-testid="bookmark-results" className={viewMode === "grid"
                ? "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3"
                : "flex flex-col gap-2"
              }>
                {store.filteredBookmarks.map((bookmark) => (
                  <BookmarkCard
                    key={bookmark.id}
                    bookmark={bookmark}
                    onDelete={handleDelete}
                    onClick={handleOpenDetail}
                    onPin={store.pinBookmark}
                    onUnpin={store.unpinBookmark}
                    onReadLater={store.markReadLater}
                    onClearReadLater={store.clearReadLater}
                    onArchive={store.archiveBookmark}
                    onMarkRead={store.markAsRead}
                    onMarkUnread={store.markAsUnread}
                    selectionMode={selectionMode}
                    selected={selectedIds.has(bookmark.id)}
                    onToggleSelect={toggleSelect}
                    searchQuery={store.debouncedSearchQuery}
                    compact={viewMode === "list"}
                  />
                ))}
              </div>
              )
            ) : totalResults === 0 && !hasLibraryContext ? (
              /* First-run / empty library state */
              <div className="flex flex-col items-center justify-center py-24 text-center">
                <div className="relative mb-6">
                  <BookmarkIcon className="h-16 w-16 text-muted-foreground/20" />
                  <div className="absolute -bottom-1 -right-1 rounded-full bg-primary p-1">
                    <Plus className="h-3 w-3 text-primary-foreground" />
                  </div>
                </div>
                <h3 className="text-lg font-semibold mb-2">Your library is empty</h3>
                <p className="text-sm text-muted-foreground max-w-xs mb-6">
                  Save links you want to read later, revisit, or organise. Paste a URL anywhere on this page to add it instantly.
                </p>
                <div className="flex gap-3">
                  <Button onClick={() => isDemoMode ? setInstallPromptOpen(true) : setAddOpen(true)}>
                    <Plus className="h-4 w-4 mr-2" />
                    Add your first bookmark
                  </Button>
                  <Button variant="outline" onClick={openImport}>
                    <Upload className="h-4 w-4 mr-2" />
                    Import from browser
                  </Button>
                </div>
                {!isDemoMode && <div className="mt-4">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      try {
                        const result = await loadDemoData();
                        toast({
                          title: "Demo bookmarks loaded",
                          description: `Created ${result.bookmarks_created} bookmarks across ${result.categories_created} categories.`,
                        });
                        qc.invalidateQueries();
                      } catch (err) {
                        toast({
                          variant: "destructive",
                          title: "Failed to load demo data",
                          description: err instanceof Error ? err.message : "Unknown error",
                        });
                      }
                    }}
                  >
                    <BookmarkIcon className="h-3.5 w-3.5 mr-1.5" />
                    Load demo bookmarks
                  </Button>
                </div>}
              </div>
            ) : (
              /* No results from search / filters */
              <div className="flex flex-col items-center justify-center py-20 text-center">
                <BookmarkIcon className="h-12 w-12 text-muted-foreground/30 mb-4" />
                <h3 className="font-medium text-muted-foreground mb-1">No bookmarks found</h3>
                <p className="text-sm text-muted-foreground/60 max-w-sm">
                  {store.searchQuery
                    ? `No results for "${store.searchQuery}". Try a different search term.`
                    : "No bookmarks match the active filters."}
                </p>
                <div className="flex gap-2 mt-4">
                  <Button size="sm" onClick={() => isDemoMode ? setInstallPromptOpen(true) : setAddOpen(true)}>
                    <Plus className="h-3.5 w-3.5 mr-1.5" />
                    Add Bookmark
                  </Button>
                  <Button variant="outline" size="sm" onClick={openImport}>
                    <Upload className="h-3.5 w-3.5 mr-1.5" />
                    Import
                  </Button>
                </div>
              </div>
            )}

            {totalResults > 0 && (
              <div className="mt-5 flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground font-mono">
                  <span>{pageSummary}</span>
                  <span aria-hidden="true">·</span>
                  <span>Page {store.currentPage} of {store.totalPages}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  <Select value={String(store.pageSize)} onValueChange={(value) => store.setPageSize(Number(value))}>
                    <SelectTrigger aria-label="Page size" className="h-8 w-[116px] text-xs font-mono">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LIBRARY_PAGE_SIZE_OPTIONS.map((size) => (
                        <SelectItem key={size} value={String(size)} className="text-xs">
                          {size} / page
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    disabled={!store.canGoPreviousPage || store.isFetchingPage}
                    onClick={store.goToPreviousPage}
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    disabled={!store.canGoNextPage || store.isFetchingPage}
                    onClick={store.goToNextPage}
                    aria-label="Next page"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
            </PipelineStatusBatchProvider>
          </main>
        </div>
      </div>

      {/* Bulk delete confirmation */}
      <AlertDialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedIds.size} bookmark{selectedIds.size !== 1 ? "s" : ""}?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove {selectedIds.size} selected bookmark{selectedIds.size !== 1 ? "s" : ""}. You can undo this from the toast notification.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleBulkDelete}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Dialogs */}
      {!isDemoMode && <AddBookmarkDialog
        open={addOpen}
        onOpenChange={handleAddOpenChange}
        onAdd={store.addBookmark}
        prefill={sharePrefill}
      />}
      {!isDemoMode && importMounted && (
        <Suspense fallback={null}>
          <ImportDialog
            open={importOpen}
            onOpenChange={setImportOpen}
            onImport={store.importBookmarks}
          />
        </Suspense>
      )}
      {isDemoMode && <DemoInstallPrompt
        open={installPromptOpen}
        onOpenChange={setInstallPromptOpen}
        action="Add or import bookmarks"
      />}
      <KeyboardShortcuts />
      {paletteMounted && (
        <Suspense fallback={null}>
          <AIPalette
            open={paletteOpen}
            onOpenChange={setPaletteOpen}
            onSelectBookmark={handlePaletteSelectBookmark}
            onAddBookmark={() => isDemoMode ? setInstallPromptOpen(true) : setAddOpen(true)}
          />
        </Suspense>
      )}
      {selectedBookmark && (
        <Suspense fallback={null}>
          <BookmarkDetail
            bookmark={selectedBookmark}
            open={detailOpen}
            onOpenChange={setDetailOpen}
            onUpdateTags={store.updateBookmarkTags}
            onUpdateCategory={store.updateBookmarkCategory}
            onUpdateField={store.updateBookmarkField}
            onUpdateNotes={store.updateBookmarkNotes}
            onPin={store.pinBookmark}
            onUnpin={store.unpinBookmark}
            onReadLater={store.markReadLater}
            onClearReadLater={store.clearReadLater}
            onArchive={(id, callbacks) => store.archiveBookmark(id, {
              onSuccess: () => { setDetailOpen(false); callbacks.onSuccess(); },
              onError: callbacks.onError,
            })}
            onMarkRead={store.markAsRead}
            onMarkUnread={store.markAsUnread}
            relatedBookmarks={relatedBookmarks}
            onSelectRelated={handleOpenDetail}
            categories={store.categories}
          />
        </Suspense>
      )}
      {prefsMounted && (
        <Suspense fallback={null}>
          <PreferencesDialog
            open={prefsOpen}
            onOpenChange={setPrefsOpen}
            showButtonLabels={showButtonLabels}
            viewMode={viewMode}
            onUpdate={updatePreferences}
            hasPassword={appLock.hasPassword}
            autoLockMinutes={appLock.autoLockMinutes}
            onSetPassword={appLock.setPassword}
            onChangePassword={appLock.changePassword}
            onRemovePassword={appLock.removePassword}
            onSetAutoLockMinutes={appLock.setAutoLockMinutes}
            onLockNow={appLock.lockNow}
          />
        </Suspense>
      )}
    </SidebarProvider>
  );
};

export default Index;
