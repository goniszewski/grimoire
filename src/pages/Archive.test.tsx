import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import Archive from "./Archive";

vi.mock("@/lib/api", () => ({
  listBookmarks: vi.fn(),
  updateBookmark: vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

import * as api from "@/lib/api";

const mockedList = api.listBookmarks as unknown as ReturnType<typeof vi.fn>;
const mockedUpdate = api.updateBookmark as unknown as ReturnType<typeof vi.fn>;

function row(id: string) {
  return {
    id,
    url: `https://example.com/${id}`,
    domain: "example.com",
    title: `Archived ${id}`,
    description: null,
    tags: [],
    favicon_url: null,
    category_id: null,
    status: "indexed",
    is_pinned: 0,
    is_archived: 1,
    read_later: 0,
    read_at: null,
    opened_count: 0,
    last_opened_at: null,
    notes: null,
    created_at: "2026-05-01T08:00:00Z",
    updated_at: "2026-05-01T08:00:00Z",
  };
}

function renderArchive(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <Archive />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Archive", () => {
  it("shows a load error with retry instead of an empty archive", async () => {
    mockedList.mockRejectedValueOnce(new Error("offline"));
    renderArchive();

    expect(await screen.findByText("Couldn't load the archive")).toBeInTheDocument();
    expect(screen.queryByText("Archive is empty")).not.toBeInTheDocument();

    mockedList.mockResolvedValueOnce({
      data: [row("a")],
      pagination: { total: 1, limit: 200, offset: 0, has_more: false },
    });
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(await screen.findByText("Archived a")).toBeInTheDocument();
  });

  it("pages through archived bookmarks beyond the first page using the daemon total", async () => {
    mockedList.mockImplementation((params: { offset?: number }) =>
      Promise.resolve(
        params.offset
          ? { data: [row("second")], pagination: { total: 2, limit: 200, offset: 200, has_more: false } }
          : { data: [row("first")], pagination: { total: 2, limit: 200, offset: 0, has_more: true } }
      )
    );
    renderArchive();

    expect(await screen.findByText("Archived first")).toBeInTheDocument();
    expect(screen.getByText("2 archived bookmarks")).toBeInTheDocument();
    expect(mockedList).toHaveBeenCalledWith({ archived: true, limit: 200, offset: 0 });

    fireEvent.click(screen.getByRole("button", { name: /load more/i }));

    expect(await screen.findByText("Archived second")).toBeInTheDocument();
    expect(mockedList).toHaveBeenCalledWith({ archived: true, limit: 200, offset: 200 });
    expect(screen.queryByRole("button", { name: /load more/i })).not.toBeInTheDocument();
  });

  it("refreshes sidebar counts and search after unarchiving, not only the lists", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    mockedList.mockResolvedValue({
      data: [row("a")],
      pagination: { total: 1, limit: 200, offset: 0, has_more: false },
    });
    mockedUpdate.mockResolvedValue({ data: row("a") });
    renderArchive(qc);

    fireEvent.click(await screen.findByTitle("Restore to library"));

    await waitFor(() => expect(mockedUpdate).toHaveBeenCalledWith("a", { is_archived: 0 }));
    await waitFor(() => {
      const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
      expect(keys).toEqual(expect.arrayContaining([JSON.stringify(["bookmarks"]), JSON.stringify(["search"])]));
    });
  });
});
