import { Component, type ErrorInfo, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { isChunkLoadError } from "@/lib/chunk-error";

interface BoundaryProps {
  children: ReactNode;
  resetKey: string;
}

interface BoundaryState {
  error: unknown;
  resetKey: string;
}

class ChunkBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState): Partial<BoundaryState> | null {
    // Navigating elsewhere gets a fresh attempt at loading that route.
    return props.resetKey !== state.resetKey ? { error: null, resetKey: props.resetKey } : null;
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    if (isChunkLoadError(error)) console.error("Route chunk failed to load", error, info);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    // Anything else is a real render error: let the app-level boundary handle it.
    if (!isChunkLoadError(error)) throw error;

    return (
      <div role="alert" className="flex min-h-[40vh] flex-col items-center justify-center gap-3 p-8 text-center">
        <h2 className="text-lg font-semibold">This page could not be loaded</h2>
        <p className="max-w-md text-sm text-muted-foreground">
          Grimoire may have been updated since this tab was opened. Reload to get the current version.
          Your library data on the local daemon is unchanged.
        </p>
        <Button type="button" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    );
  }
}

/** Wraps lazily loaded routes: a chunk that fails to load offers a reload instead of a blank app. */
export function RouteChunkBoundary({ children }: { children: ReactNode }): JSX.Element {
  const { pathname } = useLocation();
  return <ChunkBoundary resetKey={pathname}>{children}</ChunkBoundary>;
}
