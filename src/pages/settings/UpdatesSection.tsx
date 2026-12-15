import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { checkForUpdates } from "@/lib/api";
import { useMutation } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { updateCheckMessage } from "./helpers";

export function UpdatesSection() {
  const updateCheckMutation = useMutation({
    mutationFn: () => checkForUpdates(),
    onError: (err: Error) => {
      toast.error("Update check failed", { description: err.message });
    },
  });
  const updateCheckResult = updateCheckMutation.data?.data ?? null;

  return (
            <section className="space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold">Updates</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Check the configured release channel for a newer Grimoire version.
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => updateCheckMutation.mutate()}
                  disabled={updateCheckMutation.isPending}
                  className="shrink-0"
                >
                  {updateCheckMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                  )}
                  Check for updates
                </Button>
              </div>

              {updateCheckMutation.isError && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>
                    {updateCheckMutation.error instanceof Error
                      ? updateCheckMutation.error.message
                      : "Could not check for updates"}
                  </AlertDescription>
                </Alert>
              )}

              {updateCheckResult && (
                <div className="rounded border px-3 py-2 text-xs bg-muted/30 space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    {updateCheckResult.update_available ? (
                      <AlertCircle className="h-3.5 w-3.5 text-warning" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                    )}
                    <span className="font-medium">{updateCheckMessage(updateCheckResult)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
                    <span>Channel: {updateCheckResult.channel}</span>
                    <span>Current: {updateCheckResult.current_version}</span>
                    {updateCheckResult.latest && (
                      <a
                        href={updateCheckResult.latest.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-primary hover:underline"
                      >
                        View release
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              )}
            </section>
  );
}
