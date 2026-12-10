import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { lazy, Suspense, type ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { RouteChunkBoundary } from "./RouteChunkBoundary";
import { isChunkLoadError } from "@/lib/chunk-error";
import { ErrorBoundary } from "./ErrorBoundary";

afterEach(() => vi.restoreAllMocks());

function renderRoute(element: ReactElement) {
  return render(
    <MemoryRouter>
      <ErrorBoundary fallbackTitle="App-level boundary">
        <RouteChunkBoundary>
          <Suspense fallback={<p>Loading…</p>}>{element}</Suspense>
        </RouteChunkBoundary>
      </ErrorBoundary>
    </MemoryRouter>
  );
}

describe("RouteChunkBoundary", () => {
  it("offers a reload when a lazy route chunk fails to load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Broken = lazy(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/Tags-abc.js")));
    renderRoute(<Broken />);
    expect(await screen.findByText("This page could not be loaded")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  });

  it("leaves other render errors to the app-level boundary", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Throws = (): ReactElement => { throw new Error("bad data"); };
    renderRoute(<Throws />);
    expect(await screen.findByText("App-level boundary")).toBeInTheDocument();
  });

  it("recognises the chunk errors browsers raise", () => {
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
  });
});
