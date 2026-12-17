import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { ApiRestoreResult } from "@/lib/api";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { useEffect, useRef } from "react";

interface RestoreRecoveryDialogProps {
  result: ApiRestoreResult;
  healthy: boolean;
  checking: boolean;
  onCheckNow: () => void;
  onContinue: () => void;
  /** Dismiss the overlay (e.g. "continue later"); the stored state is cleared by the caller. */
  onDismiss: () => void;
}

export function RestoreRecoveryDialog({
  result,
  healthy,
  checking,
  onCheckNow,
  onContinue,
  onDismiss,
}: RestoreRecoveryDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);

  // Focus the dialog on mount and close on Escape so the overlay can never
  // trap the user when the daemon stays unhealthy.
  useEffect(() => {
    dialogRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onDismiss]);

  return (
    <div className="fixed inset-0 z-50 bg-background/95 backdrop-blur-sm px-4 py-6 overflow-y-auto">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="restore-recovery-title"
        tabIndex={-1}
        className="mx-auto max-w-2xl rounded border bg-background shadow-lg outline-none"
      >
        <div className="border-b px-5 py-4 space-y-1">
          <h2 id="restore-recovery-title" className="text-base font-semibold">
            Restart Grimoire
          </h2>
          <p className="text-xs text-muted-foreground">
            Restore finished, but the current daemon process must be restarted before the restored
            database is usable.
          </p>
        </div>
        <div className="px-5 py-4 space-y-4">
          <Alert variant={healthy ? "default" : "destructive"}>
            {healthy ? (
              <CheckCircle2 className="h-4 w-4" />
            ) : checking ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <AlertCircle className="h-4 w-4" />
            )}
            <AlertDescription>
              {healthy
                ? "Daemon health is back. The restored app is ready to use."
                : `Waiting for ${result.health_url} to become healthy after restart.`}
            </AlertDescription>
          </Alert>

          <div className="space-y-1.5">
            <Label className="text-xs">Restart command</Label>
            <pre className="whitespace-pre-wrap break-all rounded bg-muted px-3 py-2 text-xs font-mono">
              {result.restart_command}
            </pre>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs">Health check</Label>
              <code className="block rounded bg-muted px-3 py-2 text-xs font-mono break-all">
                {result.health_url}
              </code>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Rollback path</Label>
              <code className="block rounded bg-muted px-3 py-2 text-xs font-mono break-all">
                {result.rollback_path}
              </code>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Rollback instructions</Label>
            <ul className="space-y-1 rounded border bg-muted/30 px-3 py-2 text-xs">
              {result.rollback_instructions.map((instruction) => (
                <li key={instruction}>{instruction}</li>
              ))}
            </ul>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 border-t px-5 py-4">
          {!healthy && (
            <Button variant="ghost" size="sm" onClick={onDismiss}>
              Continue later
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={onCheckNow} disabled={checking}>
            {checking && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
            Check now
          </Button>
          <Button size="sm" onClick={onContinue} disabled={!healthy}>
            Continue
          </Button>
        </div>
      </div>
    </div>
  );
}
