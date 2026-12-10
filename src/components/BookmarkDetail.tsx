import { useEffect, useState } from "react";
import { useDraftAutosave } from "@/hooks/use-draft-autosave";
import { clearDraft, editDraftKey, isStringDraft, loadDraft } from "@/lib/draft-storage";
import { useQuery } from "@tanstack/react-query";
import { UIBookmark as Bookmark, bookmarkDetailKey } from "@/hooks/use-bookmarks";
import { toast } from "@/hooks/use-toast";
import { getBookmark } from "@/lib/api";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useIsMobile } from "@/hooks/use-mobile";
import { BookmarkDetailContent } from "./BookmarkDetailContent";
import { PipelineBadge } from "./PipelineBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Pencil, Check, X } from "lucide-react";
import {
  generatedFavicon,
  normaliseBookmarkMediaSet,
  normaliseDaemonMediaUrl,
} from "@/lib/media-url";

interface BookmarkDetailProps {
  bookmark: Bookmark | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdateTags: (id: string, tags: string[]) => void;
  onUpdateCategory: (id: string, category: string) => Promise<boolean> | boolean | void;
  onUpdateField: (id: string, field: "title" | "url" | "summary", value: string) => Promise<void> | void;
  onUpdateNotes: (id: string, notes: string | null) => Promise<void> | void;
  onPin?: (id: string, callbacks: { onSuccess: () => void; onError: () => void }) => void;
  onUnpin?: (id: string, callbacks: { onSuccess: () => void; onError: () => void }) => void;
  onReadLater?: (id: string, callbacks: { onSuccess: () => void; onError: () => void }) => void;
  onClearReadLater?: (id: string, callbacks: { onSuccess: () => void; onError: () => void }) => void;
  onArchive?: (id: string, callbacks: { onSuccess: () => void; onError: () => void }) => void;
  onMarkRead?: (id: string, callbacks: { onSuccess: () => void; onError: () => void }) => void;
  onMarkUnread?: (id: string, callbacks: { onSuccess: () => void; onError: () => void }) => void;
  relatedBookmarks: Bookmark[];
  onSelectRelated: (bookmark: Bookmark) => void;
  /** Used to name the category of the freshly fetched record. */
  categories?: Array<{ id: string; name: string }>;
}

/**
 * Radix handles Escape on the document before the focused field sees it, so an inline
 * editor's Escape would close the whole dialog. Fields marked data-escape-cancels-edit
 * cancel their own edit instead; the dialog stays open.
 */
function keepOpenForInlineEditEscape(event: KeyboardEvent): void {
  const target = event.target;
  if (target instanceof Element && target.closest("[data-escape-cancels-edit]")) event.preventDefault();
}

export function BookmarkDetail({
  bookmark,
  open,
  onOpenChange,
  onUpdateTags,
  onUpdateCategory,
  onUpdateField,
  onUpdateNotes,
  onPin,
  onUnpin,
  onReadLater,
  onClearReadLater,
  onArchive,
  onMarkRead,
  onMarkUnread,
  relatedBookmarks,
  onSelectRelated,
  categories,
}: BookmarkDetailProps) {
  const isMobile = useIsMobile();
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState("");
  const [titleRestored, setTitleRestored] = useState(false);
  const bookmarkId = bookmark?.id ?? null;
  const savedTitle = bookmark?.title ?? "";
  const titleDraftKey = bookmarkId ? editDraftKey(bookmarkId, "title") : null;

  // Offer back an unsaved title edit when this bookmark is opened again.
  useEffect(() => {
    if (!titleDraftKey || !open) return;
    const draft = loadDraft(titleDraftKey, isStringDraft);
    if (draft !== null && draft.trim() && draft !== savedTitle) {
      setTitleInput(draft);
      setEditingTitle(true);
      setTitleRestored(true);
    } else {
      if (draft !== null) clearDraft(titleDraftKey);
      setEditingTitle(false);
      setTitleRestored(false);
    }
    // Re-run only when the target or visibility changes, not on every title update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [titleDraftKey, open]);

  useDraftAutosave(titleDraftKey, titleInput, {
    active: editingTitle && open,
    isEmpty: (value) => !value.trim() || value === savedTitle,
  });

  const closeTitleEditor = (discardDraft = true) => {
    if (discardDraft && titleDraftKey) clearDraft(titleDraftKey);
    setTitleRestored(false);
    setEditingTitle(false);
  };

  const detailQuery = useQuery({
    queryKey: bookmarkDetailKey(bookmarkId),
    queryFn: () => getBookmark(bookmarkId!),
    enabled: open && !!bookmarkId,
    staleTime: 10_000,
  });

  if (!bookmark) return null;

  // The per-id detail query is the source of truth once loaded: the bookmark prop may be
  // a snapshot (palette, Related, share link) that list refetches never refresh, and
  // updateBookmarkMutation patches and invalidates this key.
  const detailData = detailQuery.data?.data?.id === bookmark.id ? detailQuery.data.data : undefined;
  const detailContent = detailData?.content;
  const detailMedia = normaliseBookmarkMediaSet(detailData?.media);
  const detailCategory = (() => {
    if (!detailData) return bookmark.category;
    if (!detailData.category_id) return "Uncategorized";
    if (detailData.category_id === bookmark.category_id && bookmark.category !== "Uncategorized") return bookmark.category;
    return categories?.find((c) => c.id === detailData.category_id)?.name ?? bookmark.category;
  })();
  const bookmarkWithDetail: Bookmark =
    detailData !== undefined
      ? {
          ...bookmark,
          url: detailData.url,
          title: detailData.title ?? detailData.url,
          rawTitle: detailData.title,
          domain: detailData.domain,
          tags: detailData.tags,
          category: detailCategory,
          category_id: detailData.category_id,
          status: detailData.status,
          updatedAt: detailData.updated_at,
          is_pinned: detailData.is_pinned,
          is_archived: detailData.is_archived,
          read_later: detailData.read_later,
          read_at: detailData.read_at,
          opened_count: detailData.opened_count,
          last_opened_at: detailData.last_opened_at,
          notes: detailData.notes,
          summary: detailContent?.summary ?? bookmark.summary,
          favicon:
            normaliseDaemonMediaUrl(detailData.favicon_url) ??
            detailMedia?.favicon?.url ??
            generatedFavicon(bookmark.domain),
          content: detailContent,
          media: detailMedia,
        }
      : bookmark;

  const handleTitleSubmit = () => {
    if (titleInput.trim() && titleInput.trim() !== bookmarkWithDetail.title) {
      // Keep the draft until the save succeeds, so a failed save can be restored.
      const draftKey = titleDraftKey;
      closeTitleEditor(false);
      void Promise.resolve(onUpdateField(bookmark.id, "title", titleInput.trim())).then(
        () => { if (draftKey) clearDraft(draftKey); },
        (error: unknown) => {
          toast({
            title: "Could not save title",
            description: `${error instanceof Error ? error.message : "Unknown error"}. Your draft is kept; edit the title again to retry.`,
            variant: "destructive",
          });
        },
      );
      return;
    }
    closeTitleEditor();
  };

  const headerContent = (
    <div className="flex flex-col gap-1.5 text-left">
      <div className="flex items-center gap-2">
        <img
          src={bookmarkWithDetail.favicon}
          alt=""
          className="h-5 w-5 rounded-sm"
          onError={(e) => {
            (e.target as HTMLImageElement).style.display = "none";
          }}
        />
        <span className="text-xs text-muted-foreground font-mono">{bookmarkWithDetail.domain}</span>
        <PipelineBadge bookmarkId={bookmark.id} initialStatus={bookmarkWithDetail.status} trackIndexed />
      </div>
    </div>
  );

  const editableTitle = editingTitle ? (
    <div className="flex flex-col gap-1 pr-8">
      {titleRestored && (
        <p role="status" className="text-xs text-muted-foreground">
          Restored unsaved draft —{" "}
          <button type="button" className="underline" onClick={() => closeTitleEditor()}>Discard</button>
        </p>
      )}
      <div className="flex items-center gap-1.5">
      <Input
        value={titleInput}
        onChange={(e) => setTitleInput(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && handleTitleSubmit()}
        className="h-8 text-lg font-semibold"
        autoFocus
      />
      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={handleTitleSubmit}>
        <Check className="h-3.5 w-3.5" />
      </Button>
      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={() => closeTitleEditor()}>
        <X className="h-3.5 w-3.5" />
      </Button>
      </div>
    </div>
  ) : (
    <div className="flex items-center gap-1.5 group/title">
      <span className="text-lg font-semibold leading-snug">{bookmarkWithDetail.title}</span>
      <Button
        variant="ghost"
        size="icon"
        className="h-6 w-6 shrink-0 opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100"
        aria-label="Edit bookmark title"
        onClick={() => { setTitleInput(bookmarkWithDetail.title); setEditingTitle(true); }}
      >
        <Pencil className="h-3 w-3" />
      </Button>
    </div>
  );

  const content = (
    <BookmarkDetailContent
      bookmark={bookmarkWithDetail}
      onUpdateTags={onUpdateTags}
      onUpdateCategory={onUpdateCategory}
      onUpdateNotes={onUpdateNotes}
      onPin={onPin}
      onUnpin={onUnpin}
      onReadLater={onReadLater}
      onClearReadLater={onClearReadLater}
      onArchive={onArchive}
      onMarkRead={onMarkRead}
      onMarkUnread={onMarkUnread}
      relatedBookmarks={relatedBookmarks}
      onSelectRelated={onSelectRelated}
    />
  );

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setEditingTitle(false); }}>
        <DrawerContent className="max-h-[85vh]" onEscapeKeyDown={keepOpenForInlineEditEscape}>
          <DrawerHeader className="text-left pb-2">
            {headerContent}
            <DrawerTitle className="sr-only">{bookmarkWithDetail.title}</DrawerTitle>
            {editableTitle}
          </DrawerHeader>
          <div className="overflow-y-auto px-4 pb-6">
            {content}
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setEditingTitle(false); }}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto" onEscapeKeyDown={keepOpenForInlineEditEscape}>
        <DialogHeader>
          {headerContent}
          <DialogTitle className="sr-only">{bookmarkWithDetail.title}</DialogTitle>
          {editableTitle}
        </DialogHeader>
        {content}
      </DialogContent>
    </Dialog>
  );
}
