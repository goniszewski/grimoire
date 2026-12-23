import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PipelineStatusBatchProvider } from "@/components/PipelineBadge";
import * as api from "@/lib/api";
import { LibraryMaintenanceSection } from "./LibraryMaintenanceSection";

vi.mock("@/lib/api", () => ({
  getBookmarkStatus: vi.fn(),
  getBookmarkStatuses: vi.fn(),
  getReprocessStatus: vi.fn(),
  reprocessBookmarks: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe("LibraryMaintenanceSection", () => {
  it("refetches the list's batch status after queuing a reprocess", async () => {
    const user = userEvent.setup();
    vi.mocked(api.getBookmarkStatuses).mockResolvedValue({ data: [] });
    // A plain signature keeps the contract type from being instantiated too deeply.
    const reprocess = api.reprocessBookmarks as unknown as { mockResolvedValue(value: { data: unknown }): void };
    reprocess.mockResolvedValue({ data: { batch_id: "batch-1", enqueued: 1, skipped: 0 } });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PipelineStatusBatchProvider ids={["bm-1"]}>
          <LibraryMaintenanceSection embeddingsActive />
        </PipelineStatusBatchProvider>
      </QueryClientProvider>
    );
    await waitFor(() => expect(api.getBookmarkStatuses).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: /retry failed/i }));

    await waitFor(() => expect(api.getBookmarkStatuses).toHaveBeenCalledTimes(2));
  });
});
