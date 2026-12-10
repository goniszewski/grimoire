import { MAX_TAG_NAME_LEN } from "@/lib/tag-names";

/** Slugifies one typed tag to the API's format (^[a-z0-9]+(-[a-z0-9]+)*$, max 50 characters). */
export function slugifyTag(tag: string): string {
  return tag
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_TAG_NAME_LEN)
    .replace(/-+$/, "");
}

/** Splits comma-separated tag input and normalises each entry, so "Web Dev, js" gives ["web-dev", "js"]. */
export function parseTagInput(value: string): string[] {
  return [...new Set(value.split(",").map(slugifyTag).filter(Boolean))];
}
