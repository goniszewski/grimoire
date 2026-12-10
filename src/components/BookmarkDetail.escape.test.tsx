import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { useState } from "react";
import type React from "react";
import { BookmarkDetail } from "./BookmarkDetail";
import type { UIBookmark } from "@/hooks/use-bookmarks";
import * as api from "@/lib/api";

// Real Radix Dialog and real detail body: the bug lives in how they interact.
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("./PipelineRecoveryPanel", () => ({ PipelineRecoveryPanel: () => null }));
vi.mock("./PipelineBadge", () => ({ PipelineBadge: () => null }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));
vi.mock("react-markdown", () => ({ default: ({ children }: { children: string }) => <div>{children}</div> }));

const bookmark: UIBookmark = {
  id: "bm-1",
  url: "https://example.com/article",
  title: "Test Article",
  rawTitle: "Test Article",
  summary: "A short summary",
  domain: "example.com",
  favicon: "https://example.com/favicon.ico",
  tags: [],
  category: "Tech",
  category_id: "cat-1",
  status: "indexed",
  savedAt: "2024-01-15T10:00:00Z",
  updatedAt: "2024-01-15T10:00:00Z",
  is_pinned: 0,
  is_archived: 0,
  read_later: 0,
  read_at: null,
  opened_count: 0,
  last_opened_at: null,
  notes: null,
};

function Harness({ onUpdateCategory, onOpenChange }: {
  onUpdateCategory: (id: string, category: string) => void;
  onOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const [open, setOpen] = useState(true);
  return (
    <BookmarkDetail
      bookmark={bookmark}
      open={open}
      onOpenChange={(next) => { onOpenChange(next); setOpen(next); }}
      onUpdateTags={vi.fn()}
      onUpdateCategory={onUpdateCategory}
      onUpdateField={vi.fn()}
      onUpdateNotes={vi.fn()}
      relatedBookmarks={[]}
      onSelectRelated={vi.fn()}
    />
  );
}

describe("BookmarkDetail — Escape in the category editor", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, "getBookmark").mockReturnValue(new Promise(() => undefined) as never);
  });

  it("cancels the edit without saving and keeps the dialog open", async () => {
    const user = userEvent.setup();
    const onUpdateCategory = vi.fn();
    const onOpenChange = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Harness onUpdateCategory={onUpdateCategory} onOpenChange={onOpenChange} />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole("button", { name: /change category/i }));
    const input = screen.getByLabelText(/category name/i);
    await user.clear(input);
    await user.type(input, "Science");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByLabelText(/category name/i)).not.toBeInTheDocument());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    // Nor does the blur that follows the editor closing save the cancelled value.
    expect(onUpdateCategory).not.toHaveBeenCalled();

    // A second Escape, with no editor open, closes the dialog as usual.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("still saves the category on Enter", async () => {
    const user = userEvent.setup();
    const onUpdateCategory = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Harness onUpdateCategory={onUpdateCategory} onOpenChange={vi.fn()} />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole("button", { name: /change category/i }));
    const input = screen.getByLabelText(/category name/i);
    await user.clear(input);
    await user.type(input, "Science{Enter}");
    expect(onUpdateCategory).toHaveBeenCalledTimes(1);
    expect(onUpdateCategory).toHaveBeenCalledWith("bm-1", "Science");
  });
});
