import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Revisit from "./Revisit";
import { bookmarkKeys } from "@/hooks/use-bookmarks";

vi.mock("react-markdown", () => ({ default: ({ children }: { children: string }) => <div>{children}</div> }));

function card(id: string, title: string) {
  return {
    id,
    url: `https://example.com/${id}`,
    title,
    domain: "example.com",
    description: null,
    summary: null,
    notes: null,
    screenshot_url: null,
    read_at: null,
    created_at: "2026-01-01T00:00:00Z",
  };
}

function state(current: ReturnType<typeof card>, position: number) {
  return {
    data: {
      total: 3,
      eligible: 3,
      round: {
        size: 3,
        position,
        completed: false,
        can_undo: position > 0,
        decisions: [],
        current,
        upcoming: [],
      },
    },
  };
}

vi.mock("@/lib/api", () => ({
  getBookmark: vi.fn(),
  getRevisitState: vi.fn(async () => state(card("a", "First card"), 0)),
  startRevisitRound: vi.fn(),
  actOnRevisit: vi.fn(async (id: string) =>
    id === "a" ? state(card("b", "Second card"), 1) : state(card("c", "Third card"), 2)
  ),
  undoRevisit: vi.fn(),
}));

import * as api from "@/lib/api";

async function postponeOneDay(): Promise<void> {
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Postpone for" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: "1 day" }));
}

describe("Revisit", () => {
  it("postpones two cards in a row with the same delay", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <Revisit />
        </QueryClientProvider>
      </MemoryRouter>
    );

    expect(await screen.findByText("First card")).toBeInTheDocument();
    await postponeOneDay();
    expect(await screen.findByText("Second card")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Postpone for" })).not.toBeDisabled());

    await postponeOneDay();
    await waitFor(() => expect(api.actOnRevisit).toHaveBeenCalledTimes(2));
    expect(api.actOnRevisit).toHaveBeenLastCalledWith("b", "postponed", "day");
  });

  it("shows an error with Retry instead of a blank page when Later cannot load", async () => {
    vi.mocked(api.getRevisitState).mockRejectedValueOnce(new Error("offline"));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <Revisit />
        </QueryClientProvider>
      </MemoryRouter>
    );

    expect(await screen.findByText("Couldn't load Later")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(await screen.findByText("First card")).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load Later")).not.toBeInTheDocument();
  });

  it("marks the Domains page query stale after a decision", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(bookmarkKeys.domains, [{ domain: "example.com", count: 3 }]);
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <Revisit />
        </QueryClientProvider>
      </MemoryRouter>
    );

    expect(await screen.findByText("First card")).toBeInTheDocument();
    expect(qc.getQueryState(bookmarkKeys.domains)?.isInvalidated).toBe(false);
    await postponeOneDay();
    expect(await screen.findByText("Second card")).toBeInTheDocument();
    expect(qc.getQueryState(bookmarkKeys.domains)?.isInvalidated).toBe(true);
  });
});
