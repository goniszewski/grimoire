import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useState, useMemo } from "react";
import {
  ApiError,
  listTrashedBookmarks,
  restoreBookmark,
  permanentDeleteBookmark,
} from "@/lib/api";
import type { ApiBookmark } from "@/lib/api";
import { bookmarkKeys, invalidateLibrary } from "@/hooks/use-bookmarks";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { AlertCircle, ArrowLeft, Trash2, ArchiveRestore, ExternalLink, RefreshCw, Search } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { formatDistanceToNow, differenceInDays, addDays, parseISO } from "date-fns";
import { openBookmarkExternal } from "@/lib/bookmark-open";
import { bookmarkFavicon } from "@/lib/media-url";

const RETENTION_DAYS = 30;

function daysRemaining(trashedAt: string | null): number | null {
  if (!trashedAt) return null;
  const expiry = addDays(parseISO(trashedAt), RETENTION_DAYS);
  const remaining = differenceInDays(expiry, new Date());
  return Math.max(0, remaining);
}

function DaysRemainingBadge({ days }: { days: number | null }) {
  if (days === null) return null;
  const variant = days <= 3 ? "destructive" : days <= 7 ? "secondary" : "outline";
  return (
    <Badge variant={variant} className="text-[10px] px-1.5 py-0 h-5 font-mono shrink-0">
      {days === 0 ? "expires soon" : `${days}d left`}
    </Badge>
  );
}

const trashQueryKey = bookmarkKeys.trash;
// GET /trash returns at most this many rows per request.
const TRASH_LIST_CAP = 500;

interface EmptyTrashResult {
  deleted: number;
  failed: number;
}

/** Delete trashed bookmarks batch by batch until the trash is empty or only failures remain. */
async function emptyTrash(): Promise<EmptyTrashResult> {
  let deleted = 0;
  const failedIds = new Set<string>();
  // Failed rows stay in the trash; once a page holds only failures, read past it.
  let offset = 0;
  for (;;) {
    // Fetch fresh each round so we never operate on a stale cache snapshot.
    const fresh = await listTrashedBookmarks({ limit: TRASH_LIST_CAP, offset });
    const rows = fresh.data as unknown as ApiBookmark[];
    if (rows.length === 0) break;
    const ids = rows.map((b) => b.id).filter((id) => !failedIds.has(id));
    if (ids.length === 0) {
      if (!fresh.pagination?.has_more) break;
      offset += rows.length;
      continue;
    }
    // allSettled: one failure doesn't abort the rest of the batch.
    const results = await Promise.allSettled(ids.map((id) => permanentDeleteBookmark(id)));
    results.forEach((result, index) => {
      // A 404 means the item was already purged, which is the outcome we want.
      if (result.status === "fulfilled" || (result.reason instanceof ApiError && result.reason.status === 404)) {
        deleted += 1;
      } else {
        failedIds.add(ids[index]);
      }
    });
    if (!fresh.pagination?.has_more && rows.length < TRASH_LIST_CAP) break;
  }
  return { deleted, failed: failedIds.size };
}

const Trash = () => {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");

  const { data, isLoading, isError, refetch, isRefetching } = useQuery({
    queryKey: trashQueryKey,
    queryFn: () => listTrashedBookmarks(),
  });

  const bookmarks = useMemo(() => (data?.data ?? []) as unknown as ApiBookmark[], [data]);
  // The list holds the newest page only; pagination.total is the exact trash size.
  const totalCount = data?.pagination?.total ?? bookmarks.length;
  const countLabel = `${totalCount.toLocaleString()} item${totalCount !== 1 ? "s" : ""}`;

  const restoreMutation = useMutation({
    mutationFn: (id: string) => restoreBookmark(id),
    onSuccess: (_data, id) => {
      const cached = qc.getQueryData<{ data: ApiBookmark[] }>(trashQueryKey);
      const bm = cached?.data.find((b) => b.id === id);
      // Restoring changes lists, search results and sidebar counts, not only the trash.
      invalidateLibrary(qc);
      toast({ title: "Restored", description: bm?.title ?? undefined });
    },
    onError: () => toast({ title: "Restore failed", variant: "destructive" }),
  });

  const permanentDeleteMutation = useMutation({
    mutationFn: (id: string) => permanentDeleteBookmark(id),
    // Same refresh as restore: every library view, Domains included (the trash
    // list sits under bookmarkKeys.all).
    onSuccess: () => invalidateLibrary(qc),
    onError: () => toast({ title: "Delete failed", variant: "destructive" }),
  });

  const emptyTrashMutation = useMutation({
    mutationFn: emptyTrash,
    onSuccess: ({ deleted, failed }) => {
      if (failed > 0) {
        toast({
          title: "Some items could not be deleted",
          description: `${failed} of ${deleted + failed} item${deleted + failed !== 1 ? "s" : ""} remain in trash.`,
          variant: "destructive",
        });
      } else {
        toast({ title: "Trash emptied" });
      }
    },
    onError: () => toast({ title: "Failed to empty trash", variant: "destructive" }),
    onSettled: () => invalidateLibrary(qc),
  });

  const filtered = useMemo(() => {
    if (!search.trim()) return bookmarks;
    const q = search.toLowerCase();
    return bookmarks.filter(
      (b) =>
        (b.title ?? "").toLowerCase().includes(q) ||
        b.domain.toLowerCase().includes(q) ||
        b.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [bookmarks, search]);

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/80 backdrop-blur-sm px-6 py-4">
        <div className="max-w-4xl mx-auto flex items-center gap-4">
          <Button variant="ghost" size="icon" onClick={() => navigate("/")}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="flex-1">
            <h1 className="text-lg font-semibold flex items-center gap-2">
              <Trash2 className="h-4 w-4" />
              Trash
            </h1>
            <p className="text-xs text-muted-foreground font-mono">
              {countLabel} · auto-deleted after {RETENTION_DAYS} days
              {totalCount > bookmarks.length && ` · showing newest ${bookmarks.length.toLocaleString()}`}
            </p>
          </div>
          <div className="relative w-56">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter..."
              className="pl-8 h-8 text-sm"
            />
          </div>
          {bookmarks.length > 0 && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" size="sm" className="h-8">
                  Empty trash
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Empty trash?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This will permanently delete all {countLabel} in trash. This cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    onClick={() => emptyTrashMutation.mutate()}
                  >
                    Empty trash
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-6">
        {isLoading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : isError && !data ? (
          <div className="flex flex-col items-center justify-center py-20 text-center" role="alert">
            <AlertCircle className="h-12 w-12 text-destructive/60 mb-4" />
            <h3 className="font-medium mb-1">Couldn't load the trash</h3>
            <p className="text-sm text-muted-foreground/60 mb-4">
              The local daemon did not respond. Your bookmarks are not affected.
            </p>
            <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isRefetching}>
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
              Retry
            </Button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <Trash2 className="h-12 w-12 text-muted-foreground/30 mb-4" />
            <h3 className="font-medium text-muted-foreground mb-1">
              {bookmarks.length === 0 ? "Trash is empty" : "No matches"}
            </h3>
            <p className="text-sm text-muted-foreground/60">
              {bookmarks.length === 0
                ? "Deleted bookmarks will appear here for 30 days."
                : "Try a different search term."}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {filtered.map((bm) => {
              const days = daysRemaining(bm.trashed_at);
              return (
                <div
                  key={bm.id}
                  className="group flex items-center gap-3 rounded-lg border bg-card px-4 py-2.5 transition-[border-color,box-shadow] duration-150 ease-out hover:border-primary/30 hover:shadow-sm"
                >
                  <img
                    src={bookmarkFavicon(bm.favicon_url, bm.domain)}
                    alt=""
                    className="h-4 w-4 rounded-sm shrink-0 opacity-60"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = "none";
                    }}
                  />
                  <span className="text-sm font-medium truncate min-w-0 flex-1 text-muted-foreground">
                    {bm.title ?? bm.url}
                  </span>
                  <span className="text-xs text-muted-foreground font-mono shrink-0 hidden sm:inline">
                    {bm.domain}
                  </span>
                  {bm.tags.slice(0, 2).map((tag) => (
                    <Badge key={tag} variant="secondary" className="text-[10px] px-1.5 py-0 h-5 font-mono hidden md:inline-flex">
                      {tag}
                    </Badge>
                  ))}
                  <span className="text-[10px] text-muted-foreground shrink-0 hidden lg:inline">
                    {formatDistanceToNow(new Date(bm.created_at), { addSuffix: true })}
                  </span>
                  <DaysRemainingBadge days={days} />
                  <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      title="Restore"
                      onClick={() => restoreMutation.mutate(bm.id)}
                    >
                      <ArchiveRestore className="h-3 w-3" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      title="Open"
                      onClick={() => openBookmarkExternal(bm)}
                    >
                      <ExternalLink className="h-3 w-3" />
                    </Button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 text-destructive hover:text-destructive"
                          title="Delete permanently"
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete permanently?</AlertDialogTitle>
                          <AlertDialogDescription>
                            "{bm.title ?? bm.url}" will be permanently deleted. This cannot be undone.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction
                            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                            onClick={() => permanentDeleteMutation.mutate(bm.id)}
                          >
                            Delete permanently
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
};

export default Trash;
