import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import Trash from "./Trash";

vi.mock("@/lib/api", () => {
  class ApiError extends Error {
    constructor(public status: number, public title: string, public detail?: string) {
      super(detail ?? title);
    }
  }
  return {
    ApiError,
    listTrashedBookmarks: vi.fn(),
    restoreBookmark: vi.fn(),
    permanentDeleteBookmark: vi.fn(),
  };
});

vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

import * as api from "@/lib/api";
import { toast } from "@/hooks/use-toast";

const mockedList = api.listTrashedBookmarks as unknown as ReturnType<typeof vi.fn>;
const mockedRestore = api.restoreBookmark as unknown as ReturnType<typeof vi.fn>;
const mockedDelete = api.permanentDeleteBookmark as unknown as ReturnType<typeof vi.fn>;

function row(id: string) {
  return {
    id,
    url: `https://example.com/${id}`,
    domain: "example.com",
    title: `Item ${id}`,
    tags: [],
    favicon_url: null,
    trashed_at: new Date().toISOString(),
    created_at: "2026-05-01T08:00:00Z",
  };
}

function renderTrash(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <Trash />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Trash", () => {
  it("shows a load error with retry instead of an empty trash", async () => {
    mockedList.mockRejectedValueOnce(new Error("offline"));
    renderTrash();

    expect(await screen.findByText("Couldn't load the trash")).toBeInTheDocument();
    expect(screen.queryByText("Trash is empty")).not.toBeInTheDocument();

    mockedList.mockResolvedValueOnce({ data: [row("a")] });
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(await screen.findByText("Item a")).toBeInTheDocument();
  });

  it("reports partial failure when some deletions fail", async () => {
    mockedList
      .mockResolvedValueOnce({ data: [row("a"), row("b")] })
      .mockResolvedValueOnce({ data: [row("a"), row("b")] })
      .mockResolvedValue({ data: [row("b")] });
    mockedDelete.mockImplementation((id: string) =>
      id === "b" ? Promise.reject(new Error("locked")) : Promise.resolve()
    );
    renderTrash();

    fireEvent.click(await screen.findByRole("button", { name: "Empty trash" }));
    fireEvent.click(await screen.findByRole("button", { name: "Empty trash" }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Some items could not be deleted", variant: "destructive" })
      )
    );
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Trash emptied" }));
  });

  it("keeps deleting past the 500-row list cap until the trash is empty", async () => {
    const firstBatch = Array.from({ length: 500 }, (_, i) => row(`a${i}`));
    const secondBatch = Array.from({ length: 200 }, (_, i) => row(`b${i}`));
    // The page itself renders a small list; empty-trash fetches its own fresh batches.
    mockedList
      .mockResolvedValueOnce({ data: [row("a0")] })
      .mockResolvedValueOnce({ data: firstBatch })
      .mockResolvedValueOnce({ data: secondBatch })
      .mockResolvedValue({ data: [] });
    mockedDelete.mockResolvedValue(undefined);
    renderTrash();

    fireEvent.click(await screen.findByRole("button", { name: "Empty trash" }));
    fireEvent.click(await screen.findByRole("button", { name: "Empty trash" }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Trash emptied" }));
    expect(mockedDelete).toHaveBeenCalledTimes(700);
  });

  it("treats already-purged items (404) as deleted", async () => {
    mockedList
      .mockResolvedValueOnce({ data: [row("a")] })
      .mockResolvedValueOnce({ data: [row("a")] })
      .mockResolvedValue({ data: [] });
    mockedDelete.mockRejectedValue(new api.ApiError(404, "Not Found"));
    renderTrash();

    fireEvent.click(await screen.findByRole("button", { name: "Empty trash" }));
    fireEvent.click(await screen.findByRole("button", { name: "Empty trash" }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Trash emptied" }));
  });

  it("refreshes sidebar counts and search after a restore, not only the lists", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    mockedList.mockResolvedValue({ data: [row("a")] });
    mockedRestore.mockResolvedValue(undefined);
    renderTrash(qc);

    fireEvent.click(await screen.findByTitle("Restore"));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Restored" })));
    const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    // ["bookmarks"] covers lists, trash, archive and sidebar aggregates.
    expect(keys).toEqual(expect.arrayContaining([JSON.stringify(["bookmarks"]), JSON.stringify(["search"])]));
  });
});
