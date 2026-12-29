import { memo, useEffect, useState, useRef, useMemo, type CSSProperties } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { listSuggestions, createCategory, updateCategory, deleteCategory, listCategories, type ApiCategory } from "@/lib/api";
import { suggestionKeys } from "@/hooks/use-suggestions";
import { bookmarkKeys, type UICategory } from "@/hooks/use-bookmarks";
import {
  DndContext,
  DragEndEvent,
  DragOverEvent,
  DragOverlay,
  DragStartEvent,
  PointerSensor,
  useSensor,
  useSensors,
  useDroppable,
  useDraggable,
} from "@dnd-kit/core";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarHeader,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TagCount, DomainCount } from "@/types/bookmark";
import { FolderOpen, Tag, Clock, Flame, Hash, Globe, ChevronDown, ChevronRight, ExternalLink, History, Bot, Plus, X, Archive, Check, Pencil, Trash2, FolderInput, Settings, GripVertical, BookmarkCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { generatedFavicon } from "@/lib/media-url";
import { isDemoMode } from "@/demo/enabled";
import { DemoInstallPrompt } from "@/components/DemoInstallPrompt";

const DOMAINS_COLLAPSED_COUNT = 5;
const DOMAINS_PAGE_THRESHOLD = 20;
const TAGS_COLLAPSED_COUNT = 8;
const COLLAPSED_CATEGORIES_STORAGE_KEY = "grimoire-sidebar-collapsed-categories-v1";

function loadCollapsedCategoryIds(): Set<string> {
  try {
    const stored = globalThis.localStorage?.getItem(COLLAPSED_CATEGORIES_STORAGE_KEY);
    if (!stored) return new Set();
    const ids: unknown = JSON.parse(stored);
    return Array.isArray(ids)
      ? new Set(ids.filter((id): id is string => typeof id === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function persistCollapsedCategoryIds(ids: Set<string>): void {
  try {
    if (ids.size === 0) {
      globalThis.localStorage?.removeItem(COLLAPSED_CATEGORIES_STORAGE_KEY);
      return;
    }
    globalThis.localStorage?.setItem(COLLAPSED_CATEGORIES_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // Folder disclosure remains usable when storage is unavailable.
  }
}

function getVisibleCategories(categories: UICategory[], collapsedIds: Set<string>): UICategory[] {
  const categoriesById = new Map(categories.map((category) => [category.id, category]));
  const visibilityById = new Map<string, boolean>();

  function isVisible(category: UICategory, visiting = new Set<string>()): boolean {
    const cached = visibilityById.get(category.id);
    if (cached !== undefined) return cached;

    if (visiting.has(category.id)) {
      visibilityById.set(category.id, true);
      return true;
    }

    let visible = true;
    if (category.parentId) {
      if (collapsedIds.has(category.parentId)) {
        visible = false;
      } else {
        const parent = categoriesById.get(category.parentId);
        if (parent) {
          visiting.add(category.id);
          visible = isVisible(parent, visiting);
          visiting.delete(category.id);
        }
      }
    }

    visibilityById.set(category.id, visible);
    return visible;
  }

  return categories.filter((category) => isVisible(category));
}

// ── Drag-and-drop sub-components ──────────────────────────────────────────────

interface DraggableCategoryProps {
  cat: UICategory;
  collapsed: boolean;
  hasChildren: boolean;
  isExpanded: boolean;
  selectedCategory: string | null;
  selectedCategoryId?: string | null;
  onSelectCategory: (category: string | null, categoryId?: string | null) => void;
  onToggleExpanded: (categoryId: string) => void;
  onOpenCategory: (categoryId: string) => void;
  onStartRename: (cat: UICategory) => void;
  onStartMove: (cat: UICategory) => void;
  onStartDelete: (cat: UICategory) => void;
  isDragging: boolean;
  isDropTarget: boolean;
  isDraggingAny: boolean;
}

function categoryIndentStyle(cat: UICategory, collapsed: boolean): CSSProperties | undefined {
  const depth = cat.depth ?? 0;
  if (collapsed || depth <= 0) return undefined;
  return { paddingLeft: `${depth * 0.75}rem` };
}

function isCategorySelected(
  cat: UICategory,
  selectedCategory: string | null,
  selectedCategoryId?: string | null
): boolean {
  return selectedCategoryId ? selectedCategoryId === cat.id : selectedCategory === cat.name;
}

function DraggableCategory({
  cat,
  collapsed,
  hasChildren,
  isExpanded,
  selectedCategory,
  selectedCategoryId,
  onSelectCategory,
  onToggleExpanded,
  onOpenCategory,
  onStartRename,
  onStartMove,
  onStartDelete,
  isDragging,
  isDropTarget,
  isDraggingAny,
}: DraggableCategoryProps) {
  const selected = isCategorySelected(cat, selectedCategory, selectedCategoryId);
  const { attributes, listeners, setNodeRef: setDragRef } = useDraggable({
    id: cat.id,
    disabled: collapsed || isDemoMode,
  });
  const { setNodeRef: setDropRef } = useDroppable({ id: cat.id });

  const setRef = (el: HTMLElement | null) => {
    setDragRef(el);
    setDropRef(el);
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={setRef}
          data-category-id={cat.id}
          data-depth={cat.depth ?? 0}
          style={categoryIndentStyle(cat, collapsed)}
          className={cn(
            "group relative flex items-center rounded-md transition-colors",
            isDragging && "opacity-40",
            isDropTarget && "ring-2 ring-primary/60 bg-primary/10"
          )}
        >
          {!collapsed && hasChildren && (
            <button
              type="button"
              className="flex h-8 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:pointer-events-none disabled:opacity-40"
              aria-label={`${isExpanded ? "Collapse" : "Expand"} ${cat.name} folder`}
              aria-expanded={isExpanded}
              title={`${isExpanded ? "Collapse" : "Expand"} ${cat.name}`}
              disabled={isDraggingAny}
              onClick={(event) => {
                event.stopPropagation();
                onToggleExpanded(cat.id);
              }}
            >
              {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
          )}
          {!collapsed && !hasChildren && <span aria-hidden="true" className="h-8 w-6 shrink-0" />}
          {!collapsed && !isDemoMode && isDraggingAny && (
            <span
              {...attributes}
              {...listeners}
              className="flex h-8 w-4 shrink-0 items-center justify-center text-muted-foreground/40 hover:text-muted-foreground cursor-grab active:cursor-grabbing"
              onClick={(e) => e.stopPropagation()}
            >
              <GripVertical className="h-3 w-3" />
            </span>
          )}
          {!collapsed && !isDemoMode && !isDraggingAny && (
            <span
              {...attributes}
              {...listeners}
              className="flex h-8 w-4 shrink-0 items-center justify-center text-muted-foreground/0 group-hover:text-muted-foreground/40 cursor-grab active:cursor-grabbing transition-colors"
              onClick={(e) => e.stopPropagation()}
            >
              <GripVertical className="h-3 w-3" />
            </span>
          )}
          {!collapsed && isDemoMode && <span aria-hidden="true" className="h-8 w-4 shrink-0" />}
          <SidebarMenuButton
            onClick={() => onSelectCategory(selected ? null : cat.name, selected ? null : cat.id)}
            className={cn(
              selected && "bg-accent text-accent-foreground",
              !collapsed && "min-w-0 flex-1 px-1.5 pr-8"
            )}
            tooltip={collapsed ? `${cat.name} (${cat.count})` : undefined}
          >
            {collapsed ? (
              <span className="text-[10px] font-bold uppercase shrink-0">{cat.name.slice(0, 2)}</span>
            ) : (
              <>
                {cat.color && (
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 shrink-0 rounded-full border border-border"
                    style={{ backgroundColor: cat.color }}
                  />
                )}
                {cat.icon && (
                  <span aria-hidden="true" className="max-w-8 shrink-0 truncate text-[9px] font-mono uppercase text-muted-foreground">
                    {cat.icon.slice(0, 2)}
                  </span>
                )}
                <span className="text-xs truncate">{cat.name}</span>
                <Badge variant="secondary" className="ml-auto text-[10px] h-4 px-1.5 font-mono">
                  {cat.count}
                </Badge>
              </>
            )}
          </SidebarMenuButton>
          {!collapsed && (
            <SidebarMenuAction
              showOnHover
              aria-label={`Open ${cat.name} category`}
              title={`Open ${cat.name} category`}
              onClick={(event) => {
                event.stopPropagation();
                onOpenCategory(cat.id);
              }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </SidebarMenuAction>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => onStartRename(cat)}>
          <Pencil className="h-3.5 w-3.5 mr-2" />
          Rename
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onStartMove(cat)}>
          <FolderInput className="h-3.5 w-3.5 mr-2" />
          Move to…
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onClick={() => onStartDelete(cat)}
          className="text-destructive focus:text-destructive"
        >
          <Trash2 className="h-3.5 w-3.5 mr-2" />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function RootDropZone({ isOver }: { isOver: boolean }) {
  const { setNodeRef } = useDroppable({ id: "__root__" });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "absolute inset-0 rounded-md pointer-events-none",
        isOver && "ring-2 ring-primary/60 bg-primary/10"
      )}
    />
  );
}

interface AppSidebarProps {
  categories: UICategory[];
  categoriesLoading?: boolean;
  categoriesError?: boolean;
  tags: TagCount[];
  /** Uncapped tag count when `tags` holds only the top entries. */
  tagsTotal?: number;
  domains: DomainCount[];
  /** Uncapped domain count when `domains` holds only the top entries. */
  domainsTotal?: number;
  selectedCategory: string | null;
  selectedCategoryId?: string | null;
  selectedTag: string | null;
  /** All active tags (primary first); defaults to the single selectedTag. */
  selectedTags?: string[];
  selectedDomain: string | null;
  onSelectCategory: (category: string | null, categoryId?: string | null) => void;
  onSelectTag: (tag: string | null) => void;
  /** Add/remove a tag from a multi-tag selection (Ctrl/Cmd/Shift-click on a tag). */
  onToggleTag?: (tag: string) => void;
  onSelectDomain: (domain: string | null) => void;
  totalCount: number;
}

function AppSidebarView({
  categories,
  categoriesLoading = false,
  categoriesError = false,
  tags,
  tagsTotal,
  domains,
  domainsTotal,
  selectedCategory,
  selectedCategoryId,
  selectedTag,
  selectedTags,
  selectedDomain,
  onSelectCategory,
  onSelectTag,
  onToggleTag,
  onSelectDomain,
  totalCount,
}: AppSidebarProps) {
  const { state } = useSidebar();
  const collapsed = state === "collapsed";
  const navigate = useNavigate();
  const activeTags = selectedTags ?? (selectedTag ? [selectedTag] : []);
  // Non-modifier way to multi-select (touch / keyboard): plain clicks toggle tags.
  const [combineTags, setCombineTags] = useState(false);
  const handleTagClick = (event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, tag: string) => {
    if (onToggleTag && (combineTags || event.ctrlKey || event.metaKey || event.shiftKey)) {
      onToggleTag(tag);
      return;
    }
    onSelectTag(activeTags.length === 1 && activeTags[0] === tag ? null : tag);
  };
  const [domainsExpanded, setDomainsExpanded] = useState(false);
  const [tagsExpanded, setTagsExpanded] = useState(false);
  const [collapsedCategoryIds, setCollapsedCategoryIds] = useState(loadCollapsedCategoryIds);
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const newCategoryInputRef = useRef<HTMLInputElement>(null);

  // Rename state — tracks category id
  const [renamingCategoryId, setRenamingCategoryId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  // Delete state — tracks category id
  const [deletingCategoryId, setDeletingCategoryId] = useState<string | null>(null);

  // Move state — tracks category id (used by "Move to…" dropdown)
  const [movingCategoryId, setMovingCategoryId] = useState<string | null>(null);
  const [moveTargetId, setMoveTargetId] = useState<string>("");
  const [demoPromptOpen, setDemoPromptOpen] = useState(false);

  // Drag-and-drop state
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  useEffect(() => {
    persistCollapsedCategoryIds(collapsedCategoryIds);
  }, [collapsedCategoryIds]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } })
  );

  const qc = useQueryClient();

  // Full category tree (needed to resolve name → id and for move targets)
  const { data: apiCategories = [] } = useQuery({
    queryKey: bookmarkKeys.categories,
    queryFn: async () => {
      const res = await listCategories();
      return res.data as unknown as ApiCategory[];
    },
    staleTime: 30_000,
  });

  // Flatten tree for move-target list
  const flatApiCategories = useMemo<ApiCategory[]>(() => {
    const result: ApiCategory[] = [];
    function walk(list: ApiCategory[]) {
      for (const c of list) {
        result.push(c);
        if (c.children) walk(c.children);
      }
    }
    walk(apiCategories);
    return result;
  }, [apiCategories]);

  function findApiCatById(id: string): ApiCategory | undefined {
    return flatApiCategories.find((c) => c.id === id);
  }

  function isSelectedCategoryId(categoryId: string | null): boolean {
    if (!categoryId) return false;
    if (selectedCategoryId) return selectedCategoryId === categoryId;
    return selectedCategory === findApiCatById(categoryId)?.name;
  }

  function openCategoryDetail(categoryId: string) {
    navigate(`/categories/${categoryId}`);
  }

  const createCategoryMutation = useMutation({
    mutationFn: (name: string) => createCategory(name),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: bookmarkKeys.categories });
      setAddingCategory(false);
      setNewCategoryName("");
    },
    onError: (err: Error) => {
      toast.error(err.message ?? "Failed to create category");
    },
  });

  const renameMutation = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => updateCategory(id, { name }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: bookmarkKeys.categories });
      qc.invalidateQueries({ queryKey: bookmarkKeys.lists() });
      if (isSelectedCategoryId(renamingCategoryId)) {
        onSelectCategory(res.data.name, res.data.id);
      }
      setRenamingCategoryId(null);
      setRenameValue("");
    },
    onError: (err: Error) => {
      toast.error(err.message ?? "Failed to rename category");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteCategory(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: bookmarkKeys.categories });
      qc.invalidateQueries({ queryKey: bookmarkKeys.lists() });
      if (isSelectedCategoryId(deletingCategoryId)) {
        onSelectCategory(null);
      }
      setDeletingCategoryId(null);
    },
    onError: (err: Error) => {
      toast.error(err.message ?? "Failed to delete category");
    },
  });

  const moveMutation = useMutation({
    mutationFn: ({ id, parent_id }: { id: string; parent_id: string | null }) =>
      updateCategory(id, { parent_id }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: bookmarkKeys.categories });
      setMovingCategoryId(null);
      setMoveTargetId("");
    },
    onError: (err: Error) => {
      toast.error(err.message ?? "Failed to move category");
    },
  });

  function handleCreateCategory() {
    const name = newCategoryName.trim();
    if (!name) return;
    createCategoryMutation.mutate(name);
  }

  function handleNewCategoryKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") handleCreateCategory();
    if (e.key === "Escape") {
      setAddingCategory(false);
      setNewCategoryName("");
    }
  }

  function openAddCategory() {
    if (isDemoMode) {
      setDemoPromptOpen(true);
      return;
    }
    setAddingCategory(true);
    setTimeout(() => newCategoryInputRef.current?.focus(), 0);
  }

  function startRename(cat: UICategory) {
    if (isDemoMode) {
      setDemoPromptOpen(true);
      return;
    }
    setRenamingCategoryId(cat.id);
    setRenameValue(cat.name);
    setTimeout(() => renameInputRef.current?.focus(), 0);
  }

  function commitRename() {
    const newName = renameValue.trim();
    const id = renamingCategoryId;
    if (!newName || !id) {
      setRenamingCategoryId(null);
      return;
    }
    const currentName = findApiCatById(id)?.name;
    if (newName === currentName) {
      setRenamingCategoryId(null);
      return;
    }
    renameMutation.mutate({ id, name: newName });
  }

  function handleRenameKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") commitRename();
    if (e.key === "Escape") {
      setRenamingCategoryId(null);
      setRenameValue("");
    }
  }

  function startDelete(cat: UICategory) {
    if (isDemoMode) {
      setDemoPromptOpen(true);
      return;
    }
    setDeletingCategoryId(cat.id);
  }

  function confirmDelete() {
    const id = deletingCategoryId;
    if (!id) return;
    deleteMutation.mutate(id);
  }

  function startMove(cat: UICategory) {
    if (isDemoMode) {
      setDemoPromptOpen(true);
      return;
    }
    setMovingCategoryId(cat.id);
    setMoveTargetId("__root__");
  }

  function confirmMove() {
    const id = movingCategoryId;
    if (!id) return;
    const parent_id = moveTargetId === "__root__" ? null : moveTargetId;
    moveMutation.mutate({ id, parent_id });
  }

  function handleDragStart(event: DragStartEvent) {
    setDraggingId(event.active.id as string);
  }

  function handleDragOver(event: DragOverEvent) {
    setDragOverId(event.over ? (event.over.id as string) : null);
  }

  function handleDragEnd(event: DragEndEvent) {
    const draggedId = event.active.id as string;
    const targetId = event.over?.id as string | undefined;
    setDraggingId(null);
    setDragOverId(null);

    if (isDemoMode) {
      setDemoPromptOpen(true);
      return;
    }

    if (!targetId || targetId === draggedId) return;

    // Check that target is not a descendant of dragged (prevent cycles)
    const validTargets = getMoveTargets(draggedId);
    const isValidTarget = targetId === "__root__" || validTargets.some((c) => c.id === targetId);
    if (!isValidTarget) return;

    const parent_id = targetId === "__root__" ? null : targetId;
    moveMutation.mutate({ id: draggedId, parent_id });
  }

  const { data: suggestionsData } = useQuery({
    queryKey: suggestionKeys.pending(),
    queryFn: listSuggestions,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  const pendingSuggestions = suggestionsData?.meta.pending ?? 0;

  // A selected domain or tag outside the returned top list (capped aggregates) is
  // pinned at the end of the visible list so the active filter stays highlighted.
  // Its count is unknown there, so it is shown without one.
  const pinnedDomain =
    selectedDomain && !domains.some((d) => d.domain === selectedDomain)
      ? [{ domain: selectedDomain, count: null }]
      : [];
  const visibleDomains: Array<{ domain: string; count: number | null }> = [
    ...(domainsExpanded ? domains : domains.slice(0, DOMAINS_COLLAPSED_COUNT)),
    ...pinnedDomain,
  ];
  const hasMoreDomains = domains.length > DOMAINS_COLLAPSED_COUNT;
  const domainsTruncated = (domainsTotal ?? 0) > domains.length;
  const showViewAllLink = domainsTruncated || domains.length >= DOMAINS_PAGE_THRESHOLD;
  const tagsTruncated = (tagsTotal ?? 0) > tags.length;

  const visibleTags: Array<{ tag: string; count: number | null }> = [
    ...(tagsExpanded ? tags : tags.slice(0, TAGS_COLLAPSED_COUNT)),
    ...activeTags.filter((tag) => !tags.some((t) => t.tag === tag)).map((tag) => ({ tag, count: null })),
  ];
  const hasMoreTags = tags.length > TAGS_COLLAPSED_COUNT;

  const categoryIdsWithChildren = useMemo(
    () => new Set(categories.flatMap((category) => category.parentId ? [category.parentId] : [])),
    [categories]
  );
  const visibleCategories = useMemo(
    () => getVisibleCategories(categories, collapsedCategoryIds),
    [categories, collapsedCategoryIds]
  );

  function toggleCategoryExpanded(categoryId: string) {
    setCollapsedCategoryIds((current) => {
      const next = new Set(current);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  }

  // Categories valid as move targets (excludes the category itself and its descendants)
  function getMoveTargets(movingId: string): ApiCategory[] {
    const excluded = new Set<string>();
    function collectSubtree(id: string) {
      if (excluded.has(id)) return; // already visited — also breaks any data cycles
      excluded.add(id);
      flatApiCategories.forEach((c) => {
        if (c.parent_id === id) collectSubtree(c.id);
      });
    }
    collectSubtree(movingId);
    return flatApiCategories.filter((c) => !excluded.has(c.id));
  }

  const deletingCat = deletingCategoryId ? findApiCatById(deletingCategoryId) : null;
  const deletingCatHasBookmarks = (deletingCat?.bookmark_count ?? 0) > 0;

  return (
    <>
      <Sidebar collapsible="icon">
        <SidebarHeader className="p-4">
          <div className="flex items-center gap-2">
            <Flame className="h-6 w-6 text-primary shrink-0" />
            {!collapsed && (
              <div>
                <h1 className="font-semibold text-sm tracking-tight">Grimoire</h1>
                <p className="mt-1 text-[10px] leading-tight text-muted-foreground font-mono">{totalCount} bookmarks</p>
              </div>
            )}
          </div>
        </SidebarHeader>

        <SidebarContent>
          {/* Categories */}
          <SidebarGroup>
            <SidebarGroupLabel className="flex items-center justify-between">
              <span className="flex items-center">
                <FolderOpen className="h-3.5 w-3.5 mr-1.5" />
                {!collapsed && "Categories"}
              </span>
              {!collapsed && (
                <button
                  onClick={openAddCategory}
                  className="ml-auto h-4 w-4 flex items-center justify-center rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
                  title={isDemoMode ? "Editing categories requires installing Grimoire" : "New category"}
                  aria-label={isDemoMode ? "Editing categories requires installing Grimoire" : "New category"}
                >
                  <Plus className="h-3 w-3" />
                </button>
              )}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <DndContext
                sensors={sensors}
                onDragStart={handleDragStart}
                onDragOver={handleDragOver}
                onDragEnd={handleDragEnd}
              >
              <SidebarMenu>
                {/* "Root" drop zone — drop here to make a category top-level */}
                <SidebarMenuItem>
                  <SidebarMenuButton
                    onClick={() => onSelectCategory(null)}
                    className={cn(
                      !selectedCategory && "bg-accent text-accent-foreground",
                      draggingId && dragOverId === "__root__" && "ring-2 ring-primary/60 bg-primary/10"
                    )}
                    tooltip={collapsed ? `All (${totalCount})` : undefined}
                  >
                    {collapsed ? (
                      <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <>
                        <span className="text-xs">All</span>
                        <Badge variant="secondary" className="ml-auto text-[10px] h-4 px-1.5 font-mono">
                          {totalCount}
                        </Badge>
                      </>
                    )}
                  </SidebarMenuButton>
                  {/* Invisible droppable that covers the "All" item for root-level drops */}
                  {draggingId && !collapsed && <RootDropZone isOver={dragOverId === "__root__"} />}
                </SidebarMenuItem>
                {!collapsed && categoriesLoading && (
                  <SidebarMenuItem>
                    <div className="px-2 py-1.5 text-xs text-muted-foreground">Loading categories...</div>
                  </SidebarMenuItem>
                )}
                {!collapsed && !categoriesLoading && categoriesError && (
                  <SidebarMenuItem>
                    <div className="px-2 py-1.5 text-xs text-destructive">Categories unavailable</div>
                  </SidebarMenuItem>
                )}
                {!collapsed && !categoriesLoading && !categoriesError && categories.length === 0 && !addingCategory && (
                  <SidebarMenuItem>
                    <div className="px-2 py-1.5 text-xs text-muted-foreground">No categories yet</div>
                  </SidebarMenuItem>
                )}
                {!categoriesLoading && !categoriesError && visibleCategories.map((cat) => {
                  const selected = isCategorySelected(cat, selectedCategory, selectedCategoryId);

                  return (
                    <SidebarMenuItem key={cat.id || cat.name}>
                      {renamingCategoryId === cat.id && !collapsed ? (
                        <div
                          className="flex items-center gap-1 px-2 py-1"
                          data-category-id={cat.id}
                          data-depth={cat.depth ?? 0}
                          style={categoryIndentStyle(cat, collapsed)}
                        >
                          <input
                            ref={renameInputRef}
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onKeyDown={handleRenameKeyDown}
                            onBlur={commitRename}
                            maxLength={100}
                            disabled={renameMutation.isPending}
                            className="flex-1 text-xs bg-transparent border-b border-border outline-none py-0.5"
                          />
                          <button
                            onClick={commitRename}
                            disabled={!renameValue.trim() || renameMutation.isPending}
                            className="h-4 w-4 flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30 transition-colors"
                            title="Confirm"
                          >
                            <Check className="h-3 w-3" />
                          </button>
                          <button
                            onClick={() => { setRenamingCategoryId(null); setRenameValue(""); }}
                            className="h-4 w-4 flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
                            title="Cancel"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ) : cat.id ? (
                        <DraggableCategory
                          cat={cat}
                          collapsed={collapsed}
                          hasChildren={categoryIdsWithChildren.has(cat.id)}
                          isExpanded={!collapsedCategoryIds.has(cat.id)}
                          selectedCategory={selectedCategory}
                          selectedCategoryId={selectedCategoryId}
                          onSelectCategory={onSelectCategory}
                          onToggleExpanded={toggleCategoryExpanded}
                          onOpenCategory={openCategoryDetail}
                          onStartRename={startRename}
                          onStartMove={startMove}
                          onStartDelete={startDelete}
                          isDragging={draggingId === cat.id}
                          isDropTarget={dragOverId === cat.id && draggingId !== cat.id}
                          isDraggingAny={!!draggingId}
                        />
                      ) : (
                        <div
                          data-category-id={cat.id || cat.name}
                          data-depth={cat.depth ?? 0}
                          style={categoryIndentStyle(cat, collapsed)}
                        >
                          <SidebarMenuButton
                            onClick={() => onSelectCategory(selected ? null : cat.name, selected ? null : cat.id)}
                            className={cn(selected && "bg-accent text-accent-foreground")}
                            tooltip={collapsed ? `${cat.name} (${cat.count})` : undefined}
                          >
                            {collapsed ? (
                              <span className="text-[10px] font-bold uppercase shrink-0">{cat.name.slice(0, 2)}</span>
                            ) : (
                              <>
                                {cat.color && (
                                  <span
                                    aria-hidden="true"
                                    className="h-2.5 w-2.5 shrink-0 rounded-full border border-border"
                                    style={{ backgroundColor: cat.color }}
                                  />
                                )}
                                {cat.icon && (
                                  <span aria-hidden="true" className="max-w-8 shrink-0 truncate text-[9px] font-mono uppercase text-muted-foreground">
                                    {cat.icon.slice(0, 2)}
                                  </span>
                                )}
                                <span className="text-xs truncate">{cat.name}</span>
                                <Badge variant="secondary" className="ml-auto text-[10px] h-4 px-1.5 font-mono">
                                  {cat.count}
                                </Badge>
                              </>
                            )}
                          </SidebarMenuButton>
                        </div>
                      )}
                    </SidebarMenuItem>
                  );
                })}
                {!collapsed && addingCategory && (
                  <SidebarMenuItem>
                    <div className="flex items-center gap-1 px-2 py-1">
                      <input
                        ref={newCategoryInputRef}
                        value={newCategoryName}
                        onChange={(e) => setNewCategoryName(e.target.value)}
                        onKeyDown={handleNewCategoryKeyDown}
                        onBlur={() => {
                          if (!newCategoryName.trim()) {
                            setAddingCategory(false);
                          }
                        }}
                        placeholder="Category name…"
                        maxLength={100}
                        disabled={createCategoryMutation.isPending}
                        className="flex-1 text-xs bg-transparent border-b border-border outline-none placeholder:text-muted-foreground/60 py-0.5"
                      />
                      <button
                        onClick={handleCreateCategory}
                        disabled={!newCategoryName.trim() || createCategoryMutation.isPending}
                        className="h-4 w-4 flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30 transition-colors"
                        title="Create"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                      <button
                        onClick={() => { setAddingCategory(false); setNewCategoryName(""); }}
                        className="h-4 w-4 flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
                        title="Cancel"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </SidebarMenuItem>
                )}
              </SidebarMenu>
              <DragOverlay dropAnimation={null}>
                {draggingId && (() => {
                  const cat = categories.find((c) => c.id === draggingId);
                  if (!cat) return null;
                  return (
                    <div className="flex items-center gap-2 px-2 py-1 rounded-md bg-accent text-accent-foreground text-xs shadow-lg border border-border opacity-90 w-40">
                      <GripVertical className="h-3 w-3 text-muted-foreground shrink-0" />
                      <span className="truncate">{cat.name}</span>
                    </div>
                  );
                })()}
              </DragOverlay>
              </DndContext>
            </SidebarGroupContent>
          </SidebarGroup>

          {/* Domains */}
          <SidebarGroup>
            <SidebarGroupLabel>
              <Globe className="h-3.5 w-3.5 mr-1.5" />
              {!collapsed && "Domains"}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {visibleDomains.map((d) => (
                  <SidebarMenuItem key={d.domain}>
                    <SidebarMenuButton
                      onClick={() => onSelectDomain(selectedDomain === d.domain ? null : d.domain)}
                      className={cn(selectedDomain === d.domain && "bg-accent text-accent-foreground")}
                      tooltip={collapsed ? (d.count === null ? d.domain : `${d.domain} (${d.count})`) : undefined}
                    >
                      <img
                        src={generatedFavicon(d.domain)}
                        alt=""
                        className="h-3.5 w-3.5 shrink-0 rounded-sm"
                      />
                      {!collapsed && (
                        <>
                          <span className="text-xs truncate font-mono">{d.domain}</span>
                          {d.count !== null && (
                            <Badge variant="secondary" className="ml-auto text-[10px] h-4 px-1.5 font-mono">
                              {d.count}
                            </Badge>
                          )}
                        </>
                      )}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
                {!collapsed && hasMoreDomains && (
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      onClick={() => setDomainsExpanded(!domainsExpanded)}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      {domainsExpanded ? (
                        <ChevronDown className="h-3 w-3 shrink-0" />
                      ) : (
                        <ChevronRight className="h-3 w-3 shrink-0" />
                      )}
                      <span className="text-xs">
                        {domainsExpanded ? "Show less" : `Show ${domains.length - DOMAINS_COLLAPSED_COUNT} more`}
                      </span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
                {!collapsed && showViewAllLink && (
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      onClick={() => navigate("/domains")}
                      className="text-primary hover:text-primary"
                    >
                      <ExternalLink className="h-3 w-3 shrink-0" />
                      <span className="text-xs font-medium">
                        {domainsTruncated ? `View all ${domainsTotal!.toLocaleString()} domains` : "View all domains"}
                      </span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>

          {/* Timeline + Review Queue */}
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {!isDemoMode && <SidebarMenuItem>
                  <SidebarMenuButton onClick={() => navigate("/later")} tooltip={collapsed ? "Later" : undefined}>
                    <BookmarkCheck className="h-3.5 w-3.5 shrink-0" />
                    {!collapsed && <span className="text-xs">Later</span>}
                  </SidebarMenuButton>
                </SidebarMenuItem>}
                <SidebarMenuItem>
                  <SidebarMenuButton
                    onClick={() => navigate("/timeline")}
                    tooltip={collapsed ? "Timeline" : undefined}
                  >
                    <History className="h-3.5 w-3.5 shrink-0" />
                    {!collapsed && <span className="text-xs">Timeline</span>}
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    onClick={() => navigate("/archive")}
                    tooltip={collapsed ? "Archive" : undefined}
                  >
                    <Archive className="h-3.5 w-3.5 shrink-0" />
                    {!collapsed && <span className="text-xs">Archive</span>}
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    onClick={() => navigate("/review-queue")}
                    tooltip={collapsed ? `Review Queue${pendingSuggestions > 0 ? ` (${pendingSuggestions})` : ""}` : undefined}
                  >
                    <Bot className="h-3.5 w-3.5 shrink-0" />
                    {!collapsed && (
                      <>
                        <span className="text-xs">Review Queue</span>
                        {pendingSuggestions > 0 && (
                          <Badge variant="destructive" className="ml-auto text-[10px] h-4 px-1.5 font-mono">
                            {pendingSuggestions}
                          </Badge>
                        )}
                      </>
                    )}
                    {collapsed && pendingSuggestions > 0 && (
                      <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-destructive" />
                    )}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>

          {/* Tags */}
          <SidebarGroup>
            <SidebarGroupLabel className="flex items-center justify-between">
              <span className="flex items-center">
                <Hash className="h-3.5 w-3.5 mr-1.5" />
                {!collapsed && "Tags"}
              </span>
              {!collapsed && onToggleTag && (
                <button
                  type="button"
                  onClick={() => setCombineTags((v) => !v)}
                  aria-pressed={combineTags}
                  className={cn(
                    "ml-auto mr-1 h-4 px-1 text-[10px] rounded hover:bg-accent transition-colors",
                    combineTags ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground"
                  )}
                  title="Combine tags: clicking tags adds or removes them from the filter"
                >
                  Combine
                </button>
              )}
              {!collapsed && (
                <button
                  type="button"
                  onClick={() => navigate("/tags")}
                  className={cn("h-4 w-4 flex items-center justify-center rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors", !onToggleTag && "ml-auto")}
                  title="Manage tags"
                  aria-label="Manage tags"
                >
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              {!collapsed ? (
                <div className="flex flex-wrap gap-1 px-2 pb-2">
                  {visibleTags.map((t) => (
                    <Badge
                      key={t.tag}
                      variant={activeTags.includes(t.tag) ? "default" : "secondary"}
                      className="text-[10px] px-1.5 py-0 h-5 font-mono cursor-pointer transition-colors"
                      role="button"
                      tabIndex={0}
                      aria-pressed={activeTags.includes(t.tag)}
                      title="Click to filter; Ctrl/Cmd/Shift-click or Combine tags to select several"
                      onClick={(event) => handleTagClick(event, t.tag)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          handleTagClick(event, t.tag);
                        }
                      }}
                    >
                      {t.tag}
                      {t.count !== null && <span className="ml-1 opacity-60">{t.count}</span>}
                    </Badge>
                  ))}
                  {hasMoreTags && (
                    <Badge
                      variant="outline"
                      className="text-[10px] px-1.5 py-0 h-5 font-mono cursor-pointer transition-colors text-muted-foreground hover:text-foreground"
                      onClick={() => setTagsExpanded(!tagsExpanded)}
                    >
                      {tagsExpanded ? "Show less" : `+${tags.length - TAGS_COLLAPSED_COUNT} more`}
                    </Badge>
                  )}
                  {tagsTruncated && (tagsExpanded || !hasMoreTags) && (
                    <Badge
                      variant="outline"
                      className="text-[10px] px-1.5 py-0 h-5 font-mono cursor-pointer transition-colors text-primary hover:text-primary"
                      role="link"
                      tabIndex={0}
                      title={`Showing the top ${tags.length} tags`}
                      onClick={() => navigate("/tags")}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          navigate("/tags");
                        }
                      }}
                    >
                      Show all {tagsTotal!.toLocaleString()} tags
                    </Badge>
                  )}
                </div>
              ) : (
                <SidebarMenu>
                  {tags.slice(0, 3).map((t) => (
                    <SidebarMenuItem key={t.tag}>
                      <SidebarMenuButton
                        onClick={(event) => handleTagClick(event, t.tag)}
                        className={cn(activeTags.includes(t.tag) && "bg-accent text-accent-foreground")}
                        tooltip={`#${t.tag} (${t.count})`}
                      >
                        <span className="text-[10px] font-mono shrink-0">#{t.tag.slice(0, 1)}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              )}
            </SidebarGroupContent>
          </SidebarGroup>

          {/* Settings */}
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    onClick={() => navigate("/settings")}
                    tooltip={collapsed ? "Settings" : undefined}
                  >
                    <Settings className="h-3.5 w-3.5 shrink-0" />
                    {!collapsed && <span className="text-xs">Settings</span>}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>

      {/* Delete confirmation dialog */}
      <AlertDialog open={!!deletingCategoryId} onOpenChange={(open) => !open && setDeletingCategoryId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{deletingCat?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>
              {deletingCatHasBookmarks
                ? `This category has bookmarks. They will become uncategorized after deletion.`
                : `This category will be permanently deleted.`}
              {" "}Any subcategories will be moved to this category's parent.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Move to dialog */}
      <AlertDialog open={!!movingCategoryId} onOpenChange={(open) => !open && setMovingCategoryId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Move "{findApiCatById(movingCategoryId ?? "")?.name}"</AlertDialogTitle>
            <AlertDialogDescription>
              Choose a new parent category. Select "Top level" to make it a root category.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-1 py-2">
            <Select value={moveTargetId} onValueChange={setMoveTargetId}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Select parent…" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__root__">Top level (no parent)</SelectItem>
                {movingCategoryId &&
                  getMoveTargets(movingCategoryId).map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmMove} disabled={moveMutation.isPending}>
              Move
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DemoInstallPrompt
        open={demoPromptOpen}
        onOpenChange={setDemoPromptOpen}
        action="Edit categories"
      />
    </>
  );
}

/** Memoized so typing in the library search does not re-render the whole sidebar. */
export const AppSidebar = memo(AppSidebarView);
