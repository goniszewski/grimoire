import { bookmarkFavicon } from "@/lib/media-url";

/**
 * Favicon <img> for a bookmark: daemon media URL or data: image when available,
 * otherwise the generated letter favicon. Broken sources are hidden on error.
 */
export function BookmarkFavicon({
  faviconUrl,
  domain,
  className,
}: {
  faviconUrl: string | null | undefined;
  domain: string;
  className?: string;
}) {
  return (
    <img
      src={bookmarkFavicon(faviconUrl, domain)}
      alt=""
      className={className}
      onError={(e) => {
        (e.target as HTMLImageElement).style.display = "none";
      }}
    />
  );
}
