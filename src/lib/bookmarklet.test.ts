import { describe, expect, it, vi } from "vitest";
import { generateBookmarkletUrl } from "./bookmarklet";

function run(daemonUrl?: string) {
  const url = generateBookmarkletUrl(daemonUrl);
  new Function(decodeURIComponent(url.slice("javascript:".length)))();
}

describe("generateBookmarkletUrl", () => {
  it("returns a javascript: URI that carries no token", () => {
    const url = generateBookmarkletUrl();
    expect(url.split(":", 1)[0]).toBe("javascript");
    expect(url).not.toMatch(/token|authorization|postMessage/i);
  });

  it("opens the bridge with the page details in the URL fragment", () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue({} as Window);
    const selectionSpy = vi
      .spyOn(window, "getSelection")
      .mockReturnValue({ toString: () => "100% \"selected\" #context" } as Selection);
    const originalTitle = document.title;
    document.title = "Captured title";

    try {
      run();

      const bridge = new URL(openSpy.mock.calls[0][0] as string);
      expect(bridge.origin + bridge.pathname).toBe("http://127.0.0.1:3210/capture/bookmarklet");
      expect(bridge.search).toBe("");
      expect(JSON.parse(decodeURIComponent(bridge.hash.slice(1)))).toEqual({
        url: window.location.href,
        title: "Captured title",
        selected_text: "100% \"selected\" #context",
      });
    } finally {
      document.title = originalTitle;
      selectionSpy.mockRestore();
      openSpy.mockRestore();
    }
  });

  it("uses a custom daemon URL", () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue({} as Window);
    try {
      run("http://localhost:9999");
      expect(openSpy.mock.calls[0][0]).toMatch(/^http:\/\/localhost:9999\/capture\/bookmarklet#/);
    } finally {
      openSpy.mockRestore();
    }
  });

  it("asks for popup permission when the window is blocked", () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
    try {
      run();
      expect(alertSpy).toHaveBeenCalledOnce();
    } finally {
      alertSpy.mockRestore();
      openSpy.mockRestore();
    }
  });
});
