/**
 * Netscape Bookmark File Format parser.
 *
 * Handles exports from Chrome, Firefox, Safari, and Edge.
 * The format is loosely defined HTML — parsers must be lenient.
 *
 * Structure:
 *   <H3>Folder</H3>
 *   <DL><p>
 *     <DT><A HREF="..." ADD_DATE="..." TAGS="...">Title</A>
 *     <DT><H3>Nested folder</H3>
 *     <DL><p>...</DL>
 *   </DL>
 */

import { parsePublicHttpUrl } from "../lib/public-url.js";

export interface ParsedBookmark {
  /** Source bookmark row order among <A> tags. */
  index: number;
  url: string;
  title: string;
  /** Unix timestamp (seconds) from ADD_DATE attribute, if present. */
  addDate: number | null;
  /** Raw comma-separated TAGS attribute value, if present. */
  tags: string[];
  /** Optional note-like metadata from DESCRIPTION/NOTES attributes or a following <DD>, when present. */
  notes: string | null;
  /** Folder hierarchy from outermost → innermost (empty if not in a folder). */
  folders: string[];
}

export type ParsedSkippedBookmarkReason =
  | "missing_href"
  | "invalid_url"
  | "non_http_url"
  | "private_url"
  | "credential_url";

export interface ParsedSkippedBookmark {
  /** Source bookmark row order among <A> tags. */
  index: number;
  url: string | null;
  title: string;
  tags: string[];
  folders: string[];
  reason: ParsedSkippedBookmarkReason;
  message: string;
}

export interface ParsedFolder {
  /** Folder hierarchy from outermost → this folder. */
  path: string[];
}

export interface ParseResult {
  bookmarks: ParsedBookmark[];
  skipped: ParsedSkippedBookmark[];
  /** Unique folder paths discovered in document order, including empty folders. */
  folders: ParsedFolder[];
  /** Parsing warnings (non-fatal). */
  warnings: string[];
}

// ─── Regex pattern sources ────────────────────────────────────────────────────
// Stored as strings so each matchAll call gets a fresh RegExp with its own lastIndex.

// Matches <A ...> tags (case-insensitive, multiline-safe). The body may not
// contain another "<A " so an unclosed anchor fails at the next anchor instead
// of scanning to the end of the input (which made malformed files quadratic).
const A_TAG_SRC = /<A\s([^>]*)>((?:(?!<\/A>|<A\s)[\s\S])*)<\/A>/gi.source;
// Matches <H3 ...>...</H3> — folder names
const H3_TAG_SRC = /<H3[^>]*>([\s\S]*?)<\/H3>/gi.source;
// Matches opening <DL> to track nesting depth changes
const DL_OPEN_SRC = /<DL[\s>]/gi.source;
// Matches closing </DL>
const DL_CLOSE_SRC = /<\/DL>/gi.source;

function attr(attrStr: string, name: string): string | null {
  const re = new RegExp(`${name}="([^"]*)"`, "i");
  const m = re.exec(attrStr);
  return m ? decodeHtmlEntities(m[1]) : null;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * Decode the entities bookmark exporters emit, in a single pass so that text
 * like `&amp;lt;` becomes `&lt;` and is not decoded a second time. Covers the
 * common named entities plus numeric references (`&#039;`, `&#x27;`), which PHP
 * based exporters such as Shaarli use for apostrophes.
 */
function decodeHtmlEntities(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g, (match, dec, hex, named) => {
    if (named !== undefined) return NAMED_ENTITIES[named.toLowerCase()] ?? match;
    const code = dec !== undefined ? parseInt(dec, 10) : parseInt(hex, 16);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return match;
    return String.fromCodePoint(code);
  });
}

function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, "").trim();
}

// Sticky so it matches at a given offset without copying the rest of the input.
const NOTE_AFTER_ANCHOR = /\s*<DD>([\s\S]*?)(?=\s*<DT\b|\s*<\/DL\b|\s*<DL\b|$)/iy;

function noteAfterAnchor(html: string, anchorEnd: number): string | null {
  NOTE_AFTER_ANCHOR.lastIndex = anchorEnd;
  const match = NOTE_AFTER_ANCHOR.exec(html);
  const note = match ? decodeHtmlEntities(stripTags(match[1])) : "";
  return note || null;
}

// ─── Parser ───────────────────────────────────────────────────────────────────

/**
 * Parse a Netscape bookmark HTML string.
 *
 * Strategy: single-pass token scan. We extract all tokens (H3, A, DL open/close)
 * in document order and maintain a folder stack to reconstruct hierarchy.
 */
export function parseNetscapeBookmarks(html: string): ParseResult {
  const bookmarks: ParsedBookmark[] = [];
  const skipped: ParsedSkippedBookmark[] = [];
  const folders: ParsedFolder[] = [];
  const folderKeys = new Set<string>();
  const warnings: string[] = [];

  // Build an ordered token list: { pos, type, raw }
  type TokenType = "h3" | "a" | "dl_open" | "dl_close";
  interface Token {
    pos: number;
    type: TokenType;
    raw: string;
    // for h3: folder name
    folderName?: string;
    // for a: parsed data
    href?: string;
    title?: string;
    addDate?: string | undefined;
    tags?: string | undefined;
    notes?: string | undefined;
  }

  const tokens: Token[] = [];

  for (const m of html.matchAll(new RegExp(A_TAG_SRC, "gi"))) {
    const anchorEnd = (m.index ?? 0) + m[0].length;
    tokens.push({
      pos: m.index ?? 0,
      type: "a",
      raw: m[0],
      href: attr(m[1], "HREF") ?? undefined,
      title: decodeHtmlEntities(stripTags(m[2])),
      addDate: attr(m[1], "ADD_DATE") ?? undefined,
      tags: attr(m[1], "TAGS") ?? undefined,
      notes: attr(m[1], "DESCRIPTION") ?? attr(m[1], "NOTES") ?? noteAfterAnchor(html, anchorEnd) ?? undefined,
    });
  }

  for (const m of html.matchAll(new RegExp(H3_TAG_SRC, "gi"))) {
    tokens.push({
      pos: m.index ?? 0,
      type: "h3",
      raw: m[0],
      folderName: decodeHtmlEntities(stripTags(m[1])),
    });
  }

  for (const m of html.matchAll(new RegExp(DL_OPEN_SRC, "gi"))) {
    tokens.push({ pos: m.index ?? 0, type: "dl_open", raw: m[0] });
  }

  for (const m of html.matchAll(new RegExp(DL_CLOSE_SRC, "gi"))) {
    tokens.push({ pos: m.index ?? 0, type: "dl_close", raw: m[0] });
  }

  // Sort by document position
  tokens.sort((a, b) => a.pos - b.pos);

  // Walk tokens maintaining a folder stack
  const folderStack: string[] = [];
  // Pending H3 seen before a DL_OPEN — will become a folder level
  let pendingFolder: string | null = null;
  let bookmarkIndex = 0;

  function registerFolder(path: string[]): void {
    const key = JSON.stringify(path);
    if (folderKeys.has(key)) return;
    folderKeys.add(key);
    folders.push({ path: [...path] });
  }

  for (const tok of tokens) {
    switch (tok.type) {
      case "h3":
        // H3 before its DL means it's a folder header
        pendingFolder = tok.folderName ?? null;
        break;

      case "dl_open":
        if (pendingFolder !== null) {
          folderStack.push(pendingFolder);
          registerFolder(folderStack);
          pendingFolder = null;
        }
        break;

      case "dl_close":
        if (folderStack.length > 0) folderStack.pop();
        pendingFolder = null;
        break;

      case "a": {
        const index = bookmarkIndex++;
        const href = tok.href;
        const rawTags = tok.tags ?? undefined;
        const tagList = rawTags
          ? rawTags
              .split(",")
              .map((t) => t.trim().toLowerCase())
              .filter(Boolean)
          : [];

        if (!href) {
          const message = `Skipped <A> with no HREF near position ${tok.pos}`;
          warnings.push(message);
          skipped.push({
            index,
            url: null,
            title: tok.title || "Untitled bookmark",
            tags: tagList,
            folders: [...folderStack],
            reason: "missing_href",
            message,
          });
          break;
        }

        // Validate URL: must be http/https without credentials or private hosts
        let valid = false;
        let skipReason: ParsedSkippedBookmarkReason | null = null;
        let skipMessage = "";
        const parsed = parsePublicHttpUrl(href);
        if (!parsed.ok) {
          if (parsed.reason === "protocol") {
            skipReason = "non_http_url";
            skipMessage = `Skipped non-http(s) URL: ${href.slice(0, 80)}`;
          } else if (parsed.reason === "private") {
            skipReason = "private_url";
            skipMessage = `Skipped private/internal URL: ${href.slice(0, 80)}`;
          } else if (parsed.reason === "credentials") {
            skipReason = "credential_url";
            skipMessage = `Skipped URL with embedded credentials near position ${tok.pos}`;
          } else {
            skipReason = "invalid_url";
            skipMessage = `Skipped malformed URL near position ${tok.pos}`;
          }
        } else {
          valid = true;
        }

        if (!valid) {
          warnings.push(skipMessage);
          skipped.push({
            index,
            url: href,
            title: tok.title || href,
            tags: tagList,
            folders: [...folderStack],
            reason: skipReason ?? "invalid_url",
            message: skipMessage,
          });
          break;
        }

        const addDate = tok.addDate ? parseInt(tok.addDate, 10) : null;

        bookmarks.push({
          index,
          url: href,
          title: tok.title || href,
          addDate: addDate && !isNaN(addDate) ? addDate : null,
          tags: tagList,
          notes: tok.notes?.trim() || null,
          folders: [...folderStack],
        });
        break;
      }
    }
  }

  return { bookmarks, skipped, folders, warnings };
}
