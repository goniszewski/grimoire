import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, beforeAll, vi } from "vitest";
import { AIPalette } from "./AIPalette";
import { searchBookmarks } from "@/lib/api";

// Unlike AIPalette.test.tsx, this file renders the real cmdk components so that
// client-side filtering of daemon results is exercised.
vi.mock("@/lib/api", () => ({
  searchBookmarks: vi.fn().mockResolvedValue({
    data: [{ id: "0f3a9c", title: "Dependency injection notes", url: "https://example.com/di", domain: "example.com", favicon_url: null }],
  }),
}));

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
});

describe("AIPalette filtering", () => {
  it("shows every daemon result even when the query matches neither its id nor its title", async () => {
    render(<AIPalette open onOpenChange={() => {}} onSelectBookmark={() => {}} onAddBookmark={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText("Search bookmarks…"), {
      target: { value: "kubernetes" },
    });

    expect(await screen.findByText("Dependency injection notes")).toBeInTheDocument();
    expect(screen.getByText("Add bookmark")).toBeInTheDocument();
  });

  it("says when the daemon found nothing, alongside the add action", async () => {
    (searchBookmarks as unknown as { mockResolvedValueOnce(value: unknown): void }).mockResolvedValueOnce({ data: [] });
    render(<AIPalette open onOpenChange={() => {}} onSelectBookmark={() => {}} onAddBookmark={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText("Search bookmarks…"), {
      target: { value: "kubernetes" },
    });

    expect(await screen.findByText(/No bookmarks found for/)).toBeInTheDocument();
    expect(screen.getByText("Add bookmark")).toBeInTheDocument();
  });
});
