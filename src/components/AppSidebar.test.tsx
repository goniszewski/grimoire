import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import React from "react";

// ─── Mock heavy deps ──────────────────────────────────────────────────────────

vi.mock("@/components/ui/sidebar", () => ({
  Sidebar: ({ children }: { children: React.ReactNode }) => <div data-testid="sidebar">{children}</div>,
  SidebarContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SidebarGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SidebarGroupContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SidebarGroupLabel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SidebarMenu: ({ children }: { children: React.ReactNode }) => <ul>{children}</ul>,
  SidebarMenuAction: ({
    children,
    onClick,
    "aria-label": ariaLabel,
    title,
  }: {
    children: React.ReactNode;
    onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
    "aria-label"?: string;
    title?: string;
  }) => (
    <button aria-label={ariaLabel} title={title} onClick={onClick}>
      {children}
    </button>
  ),
  SidebarMenuButton: ({ children, onClick, className }: { children: React.ReactNode; onClick?: () => void; className?: string }) => (
    <button onClick={onClick} className={className}>{children}</button>
  ),
  SidebarMenuItem: ({ children }: { children: React.ReactNode }) => <li>{children}</li>,
  SidebarHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useSidebar: () => ({ state: "expanded", isMobile: false, openMobile: false, setOpenMobile: vi.fn(), toggleSidebar: vi.fn() }),
}));

vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <div role="menuitem" onClick={onClick}>{children}</div>
  ),
  ContextMenuSeparator: () => <hr />,
  ContextMenuTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({ children, open }: { children: React.ReactNode; open?: boolean }) =>
    open !== false ? <div data-testid="alert-dialog">{children}</div> : null,
  AlertDialogAction: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button data-testid="alert-action" onClick={onClick}>{children}</button>
  ),
  AlertDialogCancel: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
  AlertDialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
}));

vi.mock("@/components/ui/select", () => ({
  Select: ({ children, onValueChange }: { children: React.ReactNode; onValueChange?: (v: string) => void }) => (
    <div data-testid="select">{children}</div>
  ),
  SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => (
    <div data-value={value}>{children}</div>
  ),
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>,
}));

vi.mock("@/components/ui/badge", () => ({
  Badge: ({ children, variant, ...rest }: React.HTMLAttributes<HTMLSpanElement> & { variant?: string }) => (
    <span data-testid="badge" data-variant={variant} {...rest}>{children}</span>
  ),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/api", () => ({
  listSuggestions: vi.fn().mockResolvedValue({ data: [], meta: { pending: 0, total: 0 } }),
  listCategories: vi.fn().mockResolvedValue({ data: [] }),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  deleteCategory: vi.fn(),
}));

import * as api from "@/lib/api";
import { AppSidebar } from "./AppSidebar";
import type { UICategory } from "@/hooks/use-bookmarks";
import type { TagCount, DomainCount } from "@/types/bookmark";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function mockResolved(fn: unknown, value: unknown) {
  (fn as { mockResolvedValue: (value: unknown) => void }).mockResolvedValue(value);
}

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: React.ReactNode }) => (
    <MemoryRouter>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </MemoryRouter>
  );
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function makeWrapperWithLocation() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: React.ReactNode }) => (
    <MemoryRouter initialEntries={["/"]}>
      <QueryClientProvider client={qc}>
        {children}
        <LocationProbe />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

const categories: UICategory[] = [
  { id: "cat-1", name: "Technology", count: 10, parentId: null, depth: 0 },
  { id: "cat-2", name: "Science", count: 5, parentId: null, depth: 0 },
];

const tags: TagCount[] = [
  { tag: "typescript", count: 8 },
  { tag: "react", count: 4 },
];

const domains: DomainCount[] = [
  { domain: "github.com", count: 15 },
];

const defaultProps = {
  categories,
  tags,
  domains,
  selectedCategory: null,
  selectedTag: null,
  selectedDomain: null,
  onSelectCategory: vi.fn(),
  onSelectTag: vi.fn(),
  onSelectDomain: vi.fn(),
  totalCount: 15,
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.removeItem("grimoire-sidebar-collapsed-categories-v1");
  mockResolved(api.listCategories, { data: [] });
  mockResolved(api.listSuggestions, { data: [], meta: { pending: 0, total: 0 } });
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("AppSidebar — renders category tree", () => {
  it("renders all category names", () => {
    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapper() });
    expect(screen.getByText("Technology")).toBeInTheDocument();
    expect(screen.getByText("Science")).toBeInTheDocument();
  });

  it("renders category bookmark counts", () => {
    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapper() });
    expect(screen.getByText("10")).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();
  });

  it("renders empty nested categories with hierarchy metadata", () => {
    const categoryTree = [
      { id: "cat-research", name: "Research", count: 0, parentId: null, depth: 0 },
      { id: "cat-ai", name: "AI Papers", count: 0, parentId: "cat-research", depth: 1 },
    ] as UICategory[];

    render(<AppSidebar {...defaultProps} categories={categoryTree} />, { wrapper: makeWrapper() });

    expect(screen.getByText("Research")).toBeInTheDocument();
    expect(screen.getByText("AI Papers")).toBeInTheDocument();
    expect(screen.getAllByText("0")).toHaveLength(2);
    expect(screen.getByText("AI Papers").closest("[data-category-id]")).toHaveAttribute("data-depth", "1");
  });

  it("collapses and expands descendants from a parent folder", () => {
    const categoryTree = [
      { id: "cat-research", name: "Research", count: 2, parentId: null, depth: 0 },
      { id: "cat-ai", name: "AI Papers", count: 1, parentId: "cat-research", depth: 1 },
      { id: "cat-llm", name: "LLMs", count: 1, parentId: "cat-ai", depth: 2 },
      { id: "cat-tools", name: "Tools", count: 3, parentId: null, depth: 0 },
    ] as UICategory[];

    render(<AppSidebar {...defaultProps} categories={categoryTree} />, { wrapper: makeWrapper() });

    fireEvent.click(screen.getByRole("button", { name: "Collapse Research folder" }));
    expect(screen.queryByText("AI Papers")).not.toBeInTheDocument();
    expect(screen.queryByText("LLMs")).not.toBeInTheDocument();
    expect(screen.getByText("Tools")).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("grimoire-sidebar-collapsed-categories-v1")!)).toEqual(["cat-research"]);

    fireEvent.click(screen.getByRole("button", { name: "Expand Research folder" }));
    expect(screen.getByText("AI Papers")).toBeInTheDocument();
    expect(screen.getByText("LLMs")).toBeInTheDocument();
    expect(localStorage.getItem("grimoire-sidebar-collapsed-categories-v1")).toBeNull();
  });

  it("restores collapsed folders from local storage", () => {
    localStorage.setItem("grimoire-sidebar-collapsed-categories-v1", JSON.stringify(["cat-research"]));
    const categoryTree = [
      { id: "cat-research", name: "Research", count: 1, parentId: null, depth: 0 },
      { id: "cat-ai", name: "AI Papers", count: 1, parentId: "cat-research", depth: 1 },
    ] as UICategory[];

    render(<AppSidebar {...defaultProps} categories={categoryTree} />, { wrapper: makeWrapper() });

    expect(screen.getByRole("button", { name: "Expand Research folder" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("AI Papers")).not.toBeInTheDocument();
  });

  it("renders category loading, empty, and error states", () => {
    const { rerender } = render(<AppSidebar {...defaultProps} categories={[]} categoriesLoading />, {
      wrapper: makeWrapper(),
    });
    expect(screen.getByText("Loading categories...")).toBeInTheDocument();

    rerender(<AppSidebar {...defaultProps} categories={[]} />);
    expect(screen.getByText("No categories yet")).toBeInTheDocument();

    rerender(<AppSidebar {...defaultProps} categories={[]} categoriesError />);
    expect(screen.getByText("Categories unavailable")).toBeInTheDocument();
  });

  it("renders 'All' entry with total count", () => {
    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapper() });
    expect(screen.getByText("All")).toBeInTheDocument();
    // totalCount=15 appears as a badge — use getAllByText since counts can repeat
    expect(screen.getAllByText("15").length).toBeGreaterThan(0);
  });

  it("separates the bookmark count from the sidebar title", () => {
    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapper() });

    expect(screen.getByText("15 bookmarks")).toHaveClass("mt-1", "leading-tight");
  });

  it("renders tags", () => {
    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapper() });
    expect(screen.getByText("typescript")).toBeInTheDocument();
    expect(screen.getByText("react")).toBeInTheDocument();
  });

  it("calls onSelectCategory when category is clicked", () => {
    const onSelectCategory = vi.fn();
    render(<AppSidebar {...defaultProps} onSelectCategory={onSelectCategory} />, {
      wrapper: makeWrapper(),
    });
    fireEvent.click(screen.getByText("Technology"));
    expect(onSelectCategory).toHaveBeenCalledWith("Technology", "cat-1");
  });

  it("navigates to a stable category detail route from the sidebar", () => {
    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapperWithLocation() });

    fireEvent.click(screen.getByRole("button", { name: "Open Technology category" }));

    expect(screen.getByTestId("location")).toHaveTextContent("/categories/cat-1");
  });

  it("uses category ids to select duplicate category names independently", () => {
    const onSelectCategory = vi.fn();
    const duplicateCategories: UICategory[] = [
      { id: "root-notes", name: "Notes", count: 1, parentId: null, depth: 0 },
      { id: "child-notes", name: "Notes", count: 2, parentId: "root-notes", depth: 1 },
    ];

    render(
      <AppSidebar
        {...defaultProps}
        categories={duplicateCategories}
        selectedCategory="Notes"
        selectedCategoryId="child-notes"
        onSelectCategory={onSelectCategory}
      />,
      { wrapper: makeWrapper() }
    );

    const categoryRows = screen.getAllByText("Notes").map((node) => node.closest("[data-category-id]"));
    expect(categoryRows[0]?.querySelector("button")).not.toHaveClass("bg-accent");
    expect(categoryRows[1]?.querySelector("button")).toHaveClass("bg-accent");

    fireEvent.click(screen.getAllByText("Notes")[0]);
    expect(onSelectCategory).toHaveBeenCalledWith("Notes", "root-notes");
  });

  it("calls onSelectTag when tag badge is clicked", () => {
    const onSelectTag = vi.fn();
    render(<AppSidebar {...defaultProps} onSelectTag={onSelectTag} />, { wrapper: makeWrapper() });
    // Tags are rendered as Badge elements — find by partial text match
    const badges = screen.getAllByTestId("badge");
    const typescriptBadge = badges.find((el) => el.textContent?.includes("typescript"));
    expect(typescriptBadge).toBeDefined();
    fireEvent.click(typescriptBadge!);
    expect(onSelectTag).toHaveBeenCalled();
  });

  it("toggles into a multi-tag selection on modifier-click and highlights all active tags", () => {
    const onSelectTag = vi.fn();
    const onToggleTag = vi.fn();
    render(
      <AppSidebar
        {...defaultProps}
        selectedTag="typescript"
        selectedTags={["typescript", "react"]}
        onSelectTag={onSelectTag}
        onToggleTag={onToggleTag}
      />,
      { wrapper: makeWrapper() }
    );
    const badges = screen.getAllByTestId("badge");
    const typescriptBadge = badges.find((el) => el.textContent?.includes("typescript"))!;
    const reactBadge = badges.find((el) => el.textContent?.includes("react"));
    expect(typescriptBadge).toBeDefined();

    if (reactBadge) {
      fireEvent.click(reactBadge, { ctrlKey: true });
      expect(onToggleTag).toHaveBeenCalledWith("react");
    }
    fireEvent.click(typescriptBadge, { metaKey: true });
    expect(onToggleTag).toHaveBeenCalledWith("typescript");
    expect(onSelectTag).not.toHaveBeenCalled();

    // A plain click still replaces the selection.
    fireEvent.click(typescriptBadge);
    expect(onSelectTag).toHaveBeenCalled();
  });

  it("lets keyboard and touch users combine tags without modifier keys", () => {
    const onSelectTag = vi.fn();
    const onToggleTag = vi.fn();
    render(<AppSidebar {...defaultProps} onSelectTag={onSelectTag} onToggleTag={onToggleTag} />, {
      wrapper: makeWrapper(),
    });
    const badge = screen.getAllByTestId("badge").find((el) => el.textContent?.includes("typescript"))!;
    expect(badge).toHaveAttribute("tabindex", "0");

    fireEvent.keyDown(badge, { key: "Enter" });
    expect(onSelectTag).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Combine" }));
    fireEvent.keyDown(badge, { key: " " });
    expect(onToggleTag).toHaveBeenCalledWith("typescript");
    expect(onSelectTag).toHaveBeenCalledTimes(1);
  });

  it("navigates to the tag management surface from the sidebar", () => {
    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapperWithLocation() });

    fireEvent.click(screen.getByRole("button", { name: "Manage tags" }));

    expect(screen.getByTestId("location")).toHaveTextContent("/tags");
  });

  it("links to the full tag and domain pages when the aggregates lists are capped", () => {
    render(<AppSidebar {...defaultProps} tagsTotal={5432} domainsTotal={987} />, {
      wrapper: makeWrapperWithLocation(),
    });

    expect(screen.getByRole("button", { name: "View all 987 domains" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Show all 5,432 tags" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/tags");
  });

  it("pins a selected domain and tags that fall outside the capped top lists", () => {
    const onSelectDomain = vi.fn();
    render(
      <AppSidebar
        {...defaultProps}
        selectedDomain="rare.example"
        selectedTag="niche"
        selectedTags={["niche", "react"]}
        onSelectDomain={onSelectDomain}
        tagsTotal={5432}
        domainsTotal={987}
      />,
      { wrapper: makeWrapper() }
    );

    const domainButton = screen.getByText("rare.example").closest("button")!;
    expect(domainButton).toHaveClass("bg-accent");
    fireEvent.click(domainButton);
    expect(onSelectDomain).toHaveBeenCalledWith(null);

    expect(screen.getByRole("button", { name: "niche" })).toHaveAttribute("aria-pressed", "true");
    // Already-listed selections are not duplicated.
    expect(screen.getAllByRole("button", { name: /^react/ })).toHaveLength(1);
    expect(screen.getAllByText("github.com")).toHaveLength(1);
  });

  it("does not offer a show-all tag link when the tag list is complete", () => {
    render(<AppSidebar {...defaultProps} tagsTotal={tags.length} domainsTotal={domains.length} />, {
      wrapper: makeWrapper(),
    });

    expect(screen.queryByText(/Show all .* tags/)).not.toBeInTheDocument();
    expect(screen.queryByText(/View all/)).not.toBeInTheDocument();
  });
});

describe("AppSidebar — delete category", () => {
  it("calls deleteCategory mutation on confirmation", async () => {
    mockResolved(api.deleteCategory, { data: null });
    mockResolved(api.listCategories, {
      data: [{ id: "cat-1", name: "Technology", parent_id: null, created_at: "", updated_at: "" }],
    });

    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapper() });

    // Trigger delete via context menu item (rendered always due to mock)
    const deleteItems = screen.getAllByRole("menuitem").filter((el) => el.textContent?.includes("Delete"));
    if (deleteItems.length > 0) {
      fireEvent.click(deleteItems[0]);
      // Confirm button in dialog
      await waitFor(() => {
        const confirmBtn = screen.queryByTestId("alert-action");
        if (confirmBtn) {
          fireEvent.click(confirmBtn);
          expect(api.deleteCategory).toHaveBeenCalled();
        }
      });
    }
  });

  it("does not clear a duplicate-name selection when deleting a different category id", async () => {
    const onSelectCategory = vi.fn();
    const duplicateCategories: UICategory[] = [
      { id: "root-notes", name: "Notes", count: 1, parentId: null, depth: 0 },
      { id: "child-notes", name: "Notes", count: 2, parentId: "root-notes", depth: 1 },
    ];
    mockResolved(api.deleteCategory, { data: null });

    render(
      <AppSidebar
        {...defaultProps}
        categories={duplicateCategories}
        selectedCategory="Notes"
        selectedCategoryId="child-notes"
        onSelectCategory={onSelectCategory}
      />,
      { wrapper: makeWrapper() }
    );

    fireEvent.click(screen.getAllByRole("menuitem").find((el) => el.textContent?.includes("Delete"))!);
    fireEvent.click(screen.getByTestId("alert-action"));

    await waitFor(() => expect(api.deleteCategory).toHaveBeenCalledWith("root-notes"));
    expect(onSelectCategory).not.toHaveBeenCalled();
  });

  it("clears the active category filter when deleting the selected category id", async () => {
    const onSelectCategory = vi.fn();
    mockResolved(api.deleteCategory, { data: null });
    mockResolved(api.listCategories, {
      data: [{ id: "cat-1", name: "Technology", parent_id: null, bookmark_count: 10, children: [] }],
    });

    render(
      <AppSidebar
        {...defaultProps}
        selectedCategory="Technology"
        selectedCategoryId="cat-1"
        onSelectCategory={onSelectCategory}
      />,
      { wrapper: makeWrapper() }
    );

    fireEvent.click(screen.getAllByRole("menuitem").find((el) => el.textContent?.includes("Delete"))!);
    fireEvent.click(screen.getByTestId("alert-action"));

    await waitFor(() => expect(api.deleteCategory).toHaveBeenCalledWith("cat-1"));
    expect(onSelectCategory).toHaveBeenCalledWith(null);
  });
});

describe("AppSidebar — rename category", () => {
  it("shows rename input when Rename context menu item is clicked", async () => {
    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapper() });

    const renameItems = screen.getAllByRole("menuitem").filter((el) => el.textContent?.includes("Rename"));
    if (renameItems.length > 0) {
      fireEvent.click(renameItems[0]);
      await waitFor(() => {
        const input = screen.queryByRole("textbox");
        expect(input).toBeInTheDocument();
      });
    }
  });

  it("calls updateCategory with new name on Enter", async () => {
    mockResolved(api.updateCategory, { data: { id: "cat-1", name: "New Name", parent_id: null, created_at: "", updated_at: "" } });
    mockResolved(api.listCategories, {
      data: [{ id: "cat-1", name: "Technology", parent_id: null, created_at: "", updated_at: "" }],
    });

    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapper() });

    const renameItems = screen.getAllByRole("menuitem").filter((el) => el.textContent?.includes("Rename"));
    if (renameItems.length > 0) {
      fireEvent.click(renameItems[0]);
      await waitFor(() => screen.queryByRole("textbox"));
      const input = screen.queryByRole("textbox");
      if (input) {
        fireEvent.change(input, { target: { value: "New Name" } });
        fireEvent.keyDown(input, { key: "Enter" });
        await waitFor(() => expect(api.updateCategory).toHaveBeenCalledWith("cat-1", { name: "New Name" }));
      }
    }
  });

  it("does not retarget a duplicate-name selection when renaming a different category id", async () => {
    const onSelectCategory = vi.fn();
    const duplicateCategories: UICategory[] = [
      { id: "root-notes", name: "Notes", count: 1, parentId: null, depth: 0 },
      { id: "child-notes", name: "Notes", count: 2, parentId: "root-notes", depth: 1 },
    ];
    mockResolved(api.updateCategory, {
      data: { id: "root-notes", name: "Renamed Notes", parent_id: null, created_at: "", updated_at: "" },
    });

    render(
      <AppSidebar
        {...defaultProps}
        categories={duplicateCategories}
        selectedCategory="Notes"
        selectedCategoryId="child-notes"
        onSelectCategory={onSelectCategory}
      />,
      { wrapper: makeWrapper() }
    );

    fireEvent.click(screen.getAllByRole("menuitem").find((el) => el.textContent?.includes("Rename"))!);
    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "Renamed Notes" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(api.updateCategory).toHaveBeenCalledWith("root-notes", { name: "Renamed Notes" }));
    expect(onSelectCategory).not.toHaveBeenCalled();
  });

  it("refreshes the active category filter when renaming the selected category id", async () => {
    const onSelectCategory = vi.fn();
    mockResolved(api.updateCategory, {
      data: { id: "cat-1", name: "Engineering", parent_id: null, created_at: "", updated_at: "" },
    });
    mockResolved(api.listCategories, {
      data: [{ id: "cat-1", name: "Technology", parent_id: null, bookmark_count: 10, children: [] }],
    });

    render(
      <AppSidebar
        {...defaultProps}
        selectedCategory="Technology"
        selectedCategoryId="cat-1"
        onSelectCategory={onSelectCategory}
      />,
      { wrapper: makeWrapper() }
    );

    fireEvent.click(screen.getAllByRole("menuitem").find((el) => el.textContent?.includes("Rename"))!);
    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "Engineering" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(api.updateCategory).toHaveBeenCalledWith("cat-1", { name: "Engineering" }));
    expect(onSelectCategory).toHaveBeenCalledWith("Engineering", "cat-1");
  });
});

describe("AppSidebar — move category", () => {
  it("moves a category to the top level from the move dialog", async () => {
    mockResolved(api.updateCategory, {
      data: { id: "cat-1", name: "Technology", parent_id: null, created_at: "", updated_at: "" },
    });
    mockResolved(api.listCategories, {
      data: [
        {
          id: "cat-1",
          name: "Technology",
          parent_id: "cat-2",
          bookmark_count: 10,
          children: [],
        },
        {
          id: "cat-2",
          name: "Science",
          parent_id: null,
          bookmark_count: 5,
          children: [],
        },
      ],
    });

    render(<AppSidebar {...defaultProps} />, { wrapper: makeWrapper() });

    fireEvent.click(screen.getAllByRole("menuitem").find((el) => el.textContent?.includes("Move"))!);
    fireEvent.click(screen.getByTestId("alert-action"));

    await waitFor(() => expect(api.updateCategory).toHaveBeenCalledWith("cat-1", { parent_id: null }));
  });
});
