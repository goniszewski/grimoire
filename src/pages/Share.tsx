import { Link, useSearchParams } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError, createBookmark } from "@/lib/api";
import { parseSharedLink, type SharedLink } from "@/lib/share-target";

const ShareForm = ({ link }: { link: SharedLink | null }) => {
  const save = useMutation({
    mutationFn: (shared: SharedLink) => createBookmark(shared.url, shared.title),
  });
  const isDuplicate = save.error instanceof ApiError && save.error.status === 409;

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted p-6">
      <div className="w-full max-w-sm space-y-4 rounded border bg-background p-6 text-center">
        <div className="space-y-4" role="status">
          {!link ? (
            <>
              <XCircle className="mx-auto h-8 w-8 text-destructive" />
              <p className="text-sm font-medium">Nothing to save</p>
              <p className="text-xs text-muted-foreground">The shared content did not include a web link.</p>
            </>
          ) : isDuplicate ? (
            <>
              <XCircle className="mx-auto h-8 w-8 text-warning" />
              <p className="text-sm font-medium">Already in Grimoire</p>
              <p className="break-words text-xs text-muted-foreground">{save.error.message}</p>
            </>
          ) : save.isError ? (
            <>
              <XCircle className="mx-auto h-8 w-8 text-destructive" />
              <p className="text-sm font-medium">Could not save</p>
              <p className="break-words text-xs text-muted-foreground">{save.error.message}</p>
            </>
          ) : save.isSuccess ? (
            <>
              <CheckCircle2 className="mx-auto h-8 w-8 text-success" />
              <p className="text-sm font-medium">Saved to Grimoire</p>
              <p className="break-all text-xs text-muted-foreground">{link.url}</p>
            </>
          ) : save.isPending ? (
            <>
              <Loader2 className="mx-auto h-8 w-8 animate-spin text-muted-foreground" />
              <p className="text-sm font-medium">Saving…</p>
            </>
          ) : (
            <>
              <h1 className="text-base font-medium">Save to Grimoire</h1>
              {link.title && <p className="break-words text-sm">{link.title}</p>}
              <p className="break-all text-xs text-muted-foreground">{link.url}</p>
            </>
          )}
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          {link && (save.isIdle || (save.isError && !isDuplicate)) && (
            <Button size="sm" onClick={() => save.mutate(link)}>
              {save.isError ? "Try again" : "Save bookmark"}
            </Button>
          )}
          <Button asChild variant="outline" size="sm">
            <Link to="/">Open Grimoire</Link>
          </Button>
        </div>
      </div>
    </main>
  );
};

const Share = () => {
  const [params] = useSearchParams();
  return <ShareForm key={params.toString()} link={parseSharedLink(params)} />;
};

export default Share;
