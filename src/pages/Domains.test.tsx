import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import Domains from "./Domains";

vi.mock("@/lib/api", () => ({
  listDomains: vi.fn(),
  listLibraryAggregates: vi.fn(),
}));

import * as api from "@/lib/api";

describe("Domains page", () => {
  it("lists every domain from GET /domains, not the capped sidebar aggregates", async () => {
    const all = Array.from({ length: 250 }, (_, i) => ({ domain: `d${i}.example.com`, count: 250 - i }));
    (api.listDomains as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ data: all });

    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <Domains />
        </QueryClientProvider>
      </MemoryRouter>
    );

    expect(await screen.findByText("250 domains")).toBeInTheDocument();
    expect(screen.getByText("d249.example.com")).toBeInTheDocument();
    expect(api.listLibraryAggregates).not.toHaveBeenCalled();
  });
});
