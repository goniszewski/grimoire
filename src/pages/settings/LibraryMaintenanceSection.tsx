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
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { PIPELINE_STATUS_BATCH_KEY } from "@/lib/pipeline-query-keys";
import { getReprocessStatus, reprocessBookmarks } from "@/lib/api";
import type { ApiReprocessBatch, ApiReprocessRequest } from "@/lib/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { reprocessQueuedDescription } from "./helpers";

export function LibraryMaintenanceSection({ embeddingsActive }: { embeddingsActive: boolean }) {
  const qc = useQueryClient();
  const [replaceAiFields, setReplaceAiFields] = useState(false);
  const [reprocessBatch, setReprocessBatch] = useState<ApiReprocessBatch | null>(null);
  const reprocessMutation = useMutation({
    mutationFn: (mode: ApiReprocessRequest["mode"]) =>
      reprocessBookmarks({ mode, replace_ai_fields: replaceAiFields }),
    onSuccess: (result) => {
      setReprocessBatch(result.data);
      qc.invalidateQueries({ queryKey: [PIPELINE_STATUS_BATCH_KEY] });
      if (result.data.status_url) {
        qc.invalidateQueries({ queryKey: ["reprocess", result.data.batch_id] });
      }
      toast.success("Reprocess queued", { description: reprocessQueuedDescription(result.data) });
    },
    onError: (err: Error) => {
      toast.error("Reprocess failed", { description: err.message });
    },
  });
  const reprocessStatusQuery = useQuery({
    queryKey: ["reprocess", reprocessBatch?.batch_id],
    queryFn: () => getReprocessStatus(reprocessBatch!.batch_id),
    enabled: !!reprocessBatch?.status_url,
    refetchInterval: (query) => {
      const status = query.state.data?.data;
      if (!status) return 2_000;
      return status.pending + status.running > 0 ? 2_000 : false;
    },
  });
  const reprocessStatus = reprocessStatusQuery.data?.data ?? null;

  return (
            <section id="settings-library" className="scroll-mt-24 space-y-4">
              <div>
                <h2 className="text-sm font-semibold">Library Maintenance</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Re-run failed work, refresh existing bookmarks, or rebuild embeddings after provider changes.
                </p>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 rounded border px-3 py-2 bg-muted/30">
                  <div className="space-y-0.5">
                    <Label htmlFor="replace-ai-fields" className="text-xs">
                      Allow AI field updates
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      Overwrite existing summaries and categories with fresh AI output. Applies to the next
                      action below only and is not saved.
                    </p>
                  </div>
                  <Switch
                    id="replace-ai-fields"
                    checked={replaceAiFields}
                    onCheckedChange={setReplaceAiFields}
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={reprocessMutation.isPending}
                    onClick={() => reprocessMutation.mutate("failed_only")}
                  >
                    {reprocessMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    Retry failed
                  </Button>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="outline" size="sm" disabled={reprocessMutation.isPending}>
                        <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                        Reprocess all
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Reprocess every bookmark?</AlertDialogTitle>
                        <AlertDialogDescription>
                          Every bookmark is fetched and processed again, which can take a while and use AI
                          provider credits.{" "}
                          {replaceAiFields
                            ? "Allow AI field updates is ON: existing summaries and categories will be overwritten."
                            : "Allow AI field updates is off: existing summaries and categories are kept."}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={() => reprocessMutation.mutate("all")}>
                          Reprocess all
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={reprocessMutation.isPending || !embeddingsActive}
                    title={embeddingsActive ? undefined : "Configure and save an embedding provider first"}
                    onClick={() => reprocessMutation.mutate("embeddings_only")}
                  >
                    <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                    Rebuild embeddings
                  </Button>
                </div>

                {!embeddingsActive && (
                  <p className="text-xs text-muted-foreground">
                    Rebuild embeddings needs a saved embedding provider (see Embedding Provider above).
                  </p>
                )}

                {reprocessBatch && (
                  <div className="rounded border px-3 py-2 text-xs bg-muted/30 space-y-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-medium">{reprocessBatch.enqueued} jobs queued</span>
                      <span className="font-mono text-muted-foreground truncate max-w-[12rem]">
                        {reprocessBatch.batch_id}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                      {reprocessBatch.skipped > 0 && <span>{reprocessBatch.skipped} skipped</span>}
                      {reprocessStatus && (
                        <>
                          <span>{reprocessStatus.pending} pending</span>
                          <span>{reprocessStatus.running} running</span>
                          <span>{reprocessStatus.done} done</span>
                          <span>{reprocessStatus.failed} failed</span>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </section>
  );
}
