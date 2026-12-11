import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DAEMON_URL, createIntegrationToken, listIntegrationTokens, revokeIntegrationToken } from "@/lib/api";
import { generateBookmarkletUrl } from "@/lib/bookmarklet";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, Globe, Key, Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

// ─── Browser Integration ──────────────────────────────────────────────────────

const TOKEN_QUERY_KEY = ["integration-tokens"] as const;

export function BrowserIntegration() {
  const qc = useQueryClient();
  const [showInstructions, setShowInstructions] = useState(false);
  const [newTokenName, setNewTokenName] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [createdToken, setCreatedToken] = useState<{ token: string } | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<string | null>(null);
  const [copiedTokenId, setCopiedTokenId] = useState<string | null>(null);

  const tokensQuery = useQuery({
    queryKey: TOKEN_QUERY_KEY,
    queryFn: listIntegrationTokens,
  });

  const createMutation = useMutation({
    mutationFn: (name: string) => createIntegrationToken(name || undefined),
    onSuccess: (result) => {
      setCreatedToken(result.data);
      setShowCreate(false);
      setNewTokenName("");
      void qc.invalidateQueries({ queryKey: TOKEN_QUERY_KEY });
    },
    onError: (err: Error) => {
      toast.error("Failed to create token", { description: err.message });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => revokeIntegrationToken(id),
    onSuccess: () => {
      setRevokeTarget(null);
      toast.success("Token revoked");
      void qc.invalidateQueries({ queryKey: TOKEN_QUERY_KEY });
    },
    onError: (err: Error) => {
      toast.error("Failed to revoke token", { description: err.message });
    },
  });

  // The full token is only shown once at creation — the list endpoint only returns the prefix.
  // So the bookmarklet button is only actionable on the newly-created token (see createdToken state).
  // On existing token rows, the button uses this stub that opens the create dialog instead.
  function fallbackBookmarklet() {
    setShowCreate(true);
    toast.info("Create a new token for a fresh bookmarklet", {
      description: "The full token is shown only when you create it. Generate a new one.",
    });
  }

  const tokens = (tokensQuery.data?.data ?? []) as Array<{ id: string; name: string; token_prefix: string; created_at: string; last_used_at: string | null; revoked_at: string | null }>;

  return (
    <section className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold">Browser Integration</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Integration tokens authenticate the official browser extension, bookmarklets, MCP clients,
            and other supported local integrations. Create a separate token for each client so you can revoke access independently.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowInstructions(!showInstructions)}
          className="shrink-0"
        >
          <Globe className="h-3.5 w-3.5 mr-1.5" />
          {showInstructions ? "Hide" : "Setup guide"}
        </Button>
      </div>

      {/* Setup instructions */}
      {showInstructions && (
        <div className="rounded border px-4 py-3 text-xs bg-muted/30 space-y-2">
          <p className="font-medium text-sm">Using integration tokens</p>
          <ol className="list-decimal list-inside space-y-1 text-muted-foreground">
            <li>Create a new token below and name it after the browser, extension, or integration that will use it.</li>
            <li>Copy the full token shown after creation — it is only displayed once.</li>
            <li>For the official Grimoire browser extension, paste the token into its connection screen.</li>
            <li>For a bookmarklet, click the new token's "Bookmarklet" button or use the copy link in the token-created message.</li>
            <li>Paste the bookmarklet code into a browser bookmark's URL field, or drag the link to your bookmarks bar.</li>
            <li>When clicked, the bookmarklet opens a short-lived Grimoire capture window. Allow popups for the page if your browser blocks it.</li>
            <li>Replace bookmarklets created by older Grimoire versions — create a new token because the old full secret cannot be recovered.</li>
          </ol>
          <p className="font-medium text-sm mt-3">Bookmarklet browser notes</p>
          <ul className="list-disc list-inside space-y-1 text-muted-foreground">
            <li><strong>Chrome / Edge:</strong> Show the bookmarks bar (Ctrl+Shift+B / Cmd+Shift+B), then drag the bookmarklet link onto it.</li>
            <li><strong>Firefox:</strong> Right-click the bookmarks bar and choose "Add Bookmark". Paste the bookmarklet code as the URL.</li>
            <li><strong>Safari:</strong> Show the Favorites bar (View → Show Favorites Bar), then drag the bookmarklet link onto it.</li>
          </ul>
          <div className="rounded bg-warning/10 border border-warning/30 px-3 py-2 text-warning">
            <strong>Security note:</strong> Treat every integration token like a password. Anyone who obtains one can
            use the local integration surfaces it authenticates. A bookmarklet embeds its token in your browser bookmarks.
          </div>
        </div>
      )}

      {/* Created token notification */}
      {createdToken && (
        <Alert>
          <Key className="h-4 w-4" />
          <AlertDescription className="space-y-1.5">
            <p className="font-medium text-sm">Token created — copy it now</p>
            <p className="text-xs">
              This token will not be shown again. If you lose it, create a new one.
            </p>
            <div className="flex items-center gap-2 mt-1">
              <code className="rounded bg-muted px-2 py-1 text-xs break-all select-all">
                {createdToken.token}
              </code>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => {
                  void navigator.clipboard.writeText(createdToken.token);
                  toast.success("Token copied");
                }}
              >
                <Copy className="h-3 w-3 mr-1" />
                Copy
              </Button>
            </div>
            <p className="text-xs mt-1">
              Paste the token into the official browser extension or another supported integration. For a bookmarklet, {" "}
              <button
                className="text-primary underline"
                onClick={() => {
                  const bookmarkletUrl = generateBookmarkletUrl(createdToken.token, DAEMON_URL);
                  void navigator.clipboard.writeText(bookmarkletUrl);
                  toast.success("Bookmarklet URL copied — paste it into a new bookmark");
                }}
              >
                copy the bookmarklet URL
              </button>{" "}
              and add it as a browser bookmark.
            </p>
          </AlertDescription>
        </Alert>
      )}

      {/* Create token dialog */}
      {showCreate && (
        <div className="rounded border p-3 space-y-3">
          <Label className="text-xs">Token name (optional)</Label>
          <div className="flex items-center gap-2">
            <Input
              value={newTokenName}
              onChange={(e) => setNewTokenName(e.target.value)}
              placeholder="e.g. My browser"
              className="text-xs h-8"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  createMutation.mutate(newTokenName);
                }
              }}
            />
            <Button
              size="sm"
              onClick={() => createMutation.mutate(newTokenName)}
              disabled={createMutation.isPending}
              className="shrink-0"
            >
              {createMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
              ) : null}
              Create
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setShowCreate(false);
                setNewTokenName("");
              }}
              className="shrink-0"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {/* Token list */}
      <div className="space-y-2">
        {tokensQuery.isLoading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" />
            Loading tokens...
          </div>
        ) : tokens.length === 0 && !showCreate ? (
          <div className="text-xs text-muted-foreground">
            No integration tokens yet. Create one for the official browser extension, a bookmarklet, an MCP client, or another supported integration.
          </div>
        ) : (
          tokens.map((token) => (
            <div
              key={token.id}
              className="rounded border px-3 py-2 text-xs bg-muted/30 flex items-center justify-between gap-2"
            >
              <div className="flex-1 min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <Key className="h-3 w-3 text-muted-foreground shrink-0" />
                  <span className="font-medium">{token.name}</span>
                  <code className="text-[10px] text-muted-foreground">
                    {token.token_prefix}...
                  </code>
                  {token.revoked_at && (
                    <span className="text-[10px] text-destructive font-medium">Revoked</span>
                  )}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  Created {new Date(token.created_at).toLocaleDateString()}
                  {token.last_used_at && (
                    <> &middot; Last used {new Date(token.last_used_at).toLocaleDateString()}</>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {!token.revoked_at && (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-[11px] px-2"
                      onClick={() => {
                        // Only the just-created token has the full secret — existing rows have
                        // only the prefix, so guide the user to create a fresh token.
                        if (createdToken && token.token_prefix === createdToken.token.slice(0, token.token_prefix.length)) {
                          const bookmarkletUrl = generateBookmarkletUrl(createdToken.token, DAEMON_URL);
                          void navigator.clipboard.writeText(bookmarkletUrl);
                          setCopiedTokenId(token.id);
                          toast.success("Bookmarklet URL copied — paste it into a new bookmark");
                        } else {
                          fallbackBookmarklet();
                        }
                      }}
                      title={createdToken?.token?.startsWith(token.token_prefix) ? "Copy bookmarklet URL" : "Create a new token first"}
                    >
                      {copiedTokenId === token.id ? (
                        <CheckCircle2 className="h-3 w-3 mr-1 text-success" />
                      ) : (
                        <Globe className="h-3 w-3 mr-1" />
                      )}
                      Bookmarklet
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                      onClick={() => setRevokeTarget(token.id)}
                      title="Revoke token"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </>
                )}
              </div>
            </div>
          ))
        )}
        {!showCreate && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowCreate(true)}
            className="text-xs"
          >
            <Key className="h-3.5 w-3.5 mr-1.5" />
            New token
          </Button>
        )}
      </div>

      {/* Revoke confirmation */}
      <AlertDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke integration token?</AlertDialogTitle>
            <AlertDialogDescription>
              Any browser extension, bookmarklet, MCP client, or other integration using this token will stop working.
              This cannot be undone. Create a new token to replace it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (revokeTarget) revokeMutation.mutate(revokeTarget);
              }}
            >
              {revokeMutation.isPending ? "Revoking..." : "Revoke"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
