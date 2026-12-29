import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

vi.mock("@/lib/api", () => ({ checkForUpdates: vi.fn(), getDaemonVersion: vi.fn() }));
vi.mock("@/demo/enabled", () => ({ isDemoMode: false }));

import * as api from "@/lib/api";
import { useUpdateCheck } from "./use-update-check";

const mockedCheck = api.checkForUpdates as unknown as ReturnType<typeof vi.fn>;
const mockedVersion = api.getDaemonVersion as unknown as ReturnType<typeof vi.fn>;

const updateResult = {
  current_version: "1.4.0",
  update_available: true,
  source: "https://api.github.com/repos/goniszewski/grimoire/releases",
  channel: "stable",
  latest: {
    version: "1.5.0",
    tag: "v1.5.0",
    name: "1.5.0",
    prerelease: false,
    published_at: "2026-12-01T00:00:00Z",
    url: "https://github.com/goniszewski/grimoire/releases/tag/v1.5.0",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockedVersion.mockResolvedValue("1.4.0");
});

describe("useUpdateCheck", () => {
  it("keeps showing the banner after a remount within the debounce window", async () => {
    mockedCheck.mockResolvedValue({ data: updateResult });

    const first = renderHook(() => useUpdateCheck());
    await waitFor(() => expect(first.result.current.showBanner).toBe(true));
    first.unmount();

    const second = renderHook(() => useUpdateCheck());
    await waitFor(() => expect(second.result.current.loading).toBe(false));
    expect(second.result.current.showBanner).toBe(true);
    expect(mockedCheck).toHaveBeenCalledTimes(1);
  });

  it("does not show the banner for a dismissed version after remount", async () => {
    mockedCheck.mockResolvedValue({ data: updateResult });

    const first = renderHook(() => useUpdateCheck());
    await waitFor(() => expect(first.result.current.showBanner).toBe(true));
    first.result.current.dismiss();
    first.unmount();

    const second = renderHook(() => useUpdateCheck());
    await waitFor(() => expect(second.result.current.loading).toBe(false));
    expect(second.result.current.showBanner).toBe(false);
  });

  it("drops the stored result after the daemon was upgraded and checks again", async () => {
    mockedCheck.mockResolvedValue({ data: updateResult });
    const first = renderHook(() => useUpdateCheck());
    await waitFor(() => expect(first.result.current.showBanner).toBe(true));
    first.unmount();

    // The user installed 1.5.0; the stored result still offers 1.5.0 to a 1.4.0 install.
    mockedVersion.mockResolvedValue("1.5.0");
    mockedCheck.mockResolvedValue({
      data: { ...updateResult, current_version: "1.5.0", update_available: false, latest: updateResult.latest },
    });
    const second = renderHook(() => useUpdateCheck());
    await waitFor(() => expect(mockedCheck).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(second.result.current.loading).toBe(false));
    expect(second.result.current.showBanner).toBe(false);
    expect(second.result.current.result?.current_version).toBe("1.5.0");
  });
});
