import { describe, expect, it } from "vitest";
import { bookmarkFavicon, generatedFavicon } from "./media-url";
import { DAEMON_URL } from "./api";

describe("bookmarkFavicon", () => {
  it("keeps daemon media URLs", () => {
    expect(bookmarkFavicon("/media/bookmarks/abc/def", "example.com")).toBe(
      `${DAEMON_URL}/media/bookmarks/abc/def`
    );
  });

  it("keeps data: image URLs", () => {
    expect(bookmarkFavicon("data:image/png;base64,AAAA", "example.com")).toBe("data:image/png;base64,AAAA");
  });

  it("falls back to the generated data: SVG for external URLs (auth-walled favicons)", () => {
    const result = bookmarkFavicon("https://auth.example.com/favicon.ico", "example.com");
    expect(result.startsWith("data:image/svg+xml,")).toBe(true);
    expect(result).toBe(generatedFavicon("example.com"));
  });

  it("falls back to the generated data: SVG when there is no favicon URL", () => {
    expect(bookmarkFavicon(null, "example.com")).toBe(generatedFavicon("example.com"));
    expect(bookmarkFavicon(undefined, "example.com")).toBe(generatedFavicon("example.com"));
  });

  it("rejects non-http URLs and credentials-bearing daemon URLs", () => {
    expect(bookmarkFavicon("javascript:alert(1)", "example.com")).toBe(generatedFavicon("example.com"));
    expect(bookmarkFavicon(`${DAEMON_URL.replace("http://", "http://user:pass@")}/media/x`, "example.com")).toBe(
      generatedFavicon("example.com")
    );
  });
});
