import { PipelineStatus, PIPELINE_LABELS } from "@/types/bookmark";
import { cn } from "@/lib/utils";
import { AlertTriangle, Sparkles } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { getBookmarkStatus, getBookmarkStatuses, type BookmarkStatusEntry } from "@/lib/api";
import { bookmarkKeys } from "@/hooks/use-bookmarks";
import { PIPELINE_FAILURE_LABELS } from "@/lib/pipeline-labels";
import { PIPELINE_STATUS_BATCH_KEY } from "@/lib/pipeline-query-keys";

// ─── Batch status context ────────────────────────────────────────────────────
// List pages wrap their cards in this provider so N cards share one polling
// request (GET /bookmarks/status?ids=…) instead of N per-card requests.

// One GET /bookmarks/:id/status entry (plain interface to avoid deep
// contract-type instantiation in the context generic).
type BatchStatusItem = BookmarkStatusEntry;

const BatchStatusContext = createContext<Map<string, BatchStatusItem> | null>(null);

export function PipelineStatusBatchProvider({ ids, children }: { ids: string[]; children: ReactNode }) {
  const idsKey = useMemo(() => [...ids].sort((a, b) => a.localeCompare(b)).join(","), [ids]);
  const { data } = useQuery({
    queryKey: [PIPELINE_STATUS_BATCH_KEY, idsKey],
    queryFn: async () => (await getBookmarkStatuses(idsKey ? idsKey.split(",") : [])).data,
    enabled: ids.length > 0,
    staleTime: 5_000,
    refetchInterval: (query) => {
      const list = query.state.data;
      if (!list) return 3000;
      const anyActive = list.some(
        (s) =>
          s.bookmarkStatus !== "indexed" ||
          s.job?.status === "pending" ||
          s.job?.status === "running"
      );
      return anyActive ? 3000 : false;
    },
  });
  const map = useMemo(() => new Map((data ?? []).map((s) => [s.bookmarkId, s])), [data]);
  return <BatchStatusContext.Provider value={map}>{children}</BatchStatusContext.Provider>;
}

const statusStyles: Record<PipelineStatus, string> = {
  saved: "bg-pipeline-saved/15 text-pipeline-saved border-pipeline-saved/30",
  fetched: "bg-pipeline-fetched/15 text-pipeline-fetched border-pipeline-fetched/30",
  extracted: "bg-pipeline-extracted/15 text-pipeline-extracted border-pipeline-extracted/30",
  ai_enriched: "bg-pipeline-ai-enriched/15 text-pipeline-ai-enriched border-pipeline-ai-enriched/30",
  indexed: "bg-pipeline-indexed/15 text-pipeline-indexed border-pipeline-indexed/30",
};

const errorStyle = "bg-destructive/15 text-destructive border-destructive/30";

interface PipelineBadgeProps {
  bookmarkId: string;
  initialStatus: PipelineStatus;
  className?: string;
  /**
   * Also fetch status when the bookmark is already indexed, so reprocess jobs and
   * later failures show. The detail view sets this; list cards skip the request.
   */
  trackIndexed?: boolean;
}

type StatusSnapshot = { bookmarkStatus: PipelineStatus; jobActive: boolean };

export function PipelineBadge({ bookmarkId, initialStatus, className, trackIndexed = false }: PipelineBadgeProps) {
  const qc = useQueryClient();
  const previous = useRef<StatusSnapshot>({ bookmarkStatus: initialStatus, jobActive: false });
  // When a list-level batch provider is present, the badge reads from it and
  // skips its own per-card request.
  const batch = useContext(BatchStatusContext);
  const batchStatus = batch?.get(bookmarkId) ?? null;

  const { data } = useQuery({
    queryKey: ["pipeline-status", bookmarkId],
    queryFn: async () => {
      const res = await getBookmarkStatus(bookmarkId);
      return res.data;
    },
    // Poll while a pipeline job is still active, including reprocess jobs for indexed bookmarks.
    refetchInterval: (query) => {
      const jobStatus = query.state.data?.job?.status;
      if (jobStatus === "pending" || jobStatus === "running") return 3000;
      if (jobStatus === "done" || jobStatus === "failed") return false;
      const s = query.state.data?.bookmarkStatus;
      if (s === "indexed") return false;
      if (query.state.data?.last_failure) return false;
      return 3000;
    },
    enabled: !!bookmarkId && !batch && (trackIndexed || initialStatus !== "indexed"),
    staleTime: 5_000,
  });

  // Prefer the list-level batch result when available.
  const resolved = batchStatus ?? data;

  // Refresh the list and the open detail only when processing actually finishes,
  // not every time an already-indexed badge mounts.
  const dataStatus = resolved?.bookmarkStatus;
  const dataJobStatus = resolved?.job?.status;
  useEffect(() => {
    if (!dataStatus) return;
    const jobActive = dataJobStatus === "pending" || dataJobStatus === "running";
    const before = previous.current;
    previous.current = { bookmarkStatus: dataStatus, jobActive };
    const becameIndexed = dataStatus === "indexed" && before.bookmarkStatus !== "indexed";
    const jobFinished = before.jobActive && !jobActive;
    if (becameIndexed || jobFinished) {
      qc.invalidateQueries({ queryKey: bookmarkKeys.lists() });
      qc.invalidateQueries({ queryKey: ["bookmark-detail", bookmarkId] });
    }
  }, [dataStatus, dataJobStatus, bookmarkId, qc]);

  const status: PipelineStatus = resolved?.bookmarkStatus ?? initialStatus;
  const jobStatus = resolved?.job?.status;
  const hasActiveJob = jobStatus === "pending" || jobStatus === "running";
  const jobFailed = resolved?.job?.status === "failed";
  const jobError = resolved?.job?.error;
  const lastFailure = resolved?.last_failure ?? null;
  const hasFailure = !hasActiveJob && (jobFailed || !!lastFailure);
  const failureLabel = lastFailure
    ? PIPELINE_FAILURE_LABELS[lastFailure.stage]
    : PIPELINE_LABELS[status];
  const failureMessage = jobError ?? lastFailure?.message ?? null;
  const isProcessing = hasActiveJob || (status !== "indexed" && !hasFailure);
  const isAiEnriched = !hasFailure && status === "ai_enriched";
  const accessibleLabel = isAiEnriched ? "AI enriched" : undefined;
  const badgeClassName = isAiEnriched
    ? cn("inline-flex h-8 w-8 items-center justify-center text-pipeline-ai-enriched", className)
    : cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium font-mono",
        hasFailure ? errorStyle : statusStyles[status],
        className
      );

  const badge = (
    <span
      aria-label={accessibleLabel}
      title={accessibleLabel}
      className={badgeClassName}
    >
      {hasFailure && <AlertTriangle className="h-3 w-3" />}
      {!isAiEnriched && !hasFailure && isProcessing && (
        <span className="relative flex h-1.5 w-1.5">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-current opacity-75" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-current" />
        </span>
      )}
      {!isAiEnriched && !hasFailure && !isProcessing && <span className="inline-flex h-1.5 w-1.5 rounded-full bg-current" />}
      {hasFailure ? (
        `Failed: ${failureLabel}`
      ) : isAiEnriched ? (
        <Sparkles className="h-5 w-5 stroke-[2.4]" aria-hidden="true" />
      ) : (
        PIPELINE_LABELS[status]
      )}
    </span>
  );

  if (hasFailure && failureMessage) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{badge}</TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-xs text-xs">
          <p className="font-medium">Pipeline failed at {failureLabel}</p>
          <p className="text-muted-foreground mt-1">{failureMessage}</p>
        </TooltipContent>
      </Tooltip>
    );
  }

  return badge;
}
