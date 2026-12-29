const LINK_LINE = /^https?:\/\/\S+$/i;

export interface PastedLinks {
  links: string[];
  /** Lines left out because they read as the title of the link below them. */
  skippedTitles: number;
}

/**
 * Splits pasted text into the entries to save. Safari's "Copy Links" puts each
 * tab's title on its own line above the URL, so a line without "://" that sits
 * directly above a link is treated as a title. Anything else is kept, so that
 * invalid entries are still reported to the user.
 */
export function parsePastedLinks(text: string): PastedLinks {
  const lines = text.split(/\r?\n|\r/).map((line) => line.trim()).filter(Boolean);
  const entries = lines.filter((line, index) => line.includes("://") || !LINK_LINE.test(lines[index + 1] ?? ""));
  return {
    links: entries.flatMap((line) => line.split(/\s+/)),
    skippedTitles: lines.length - entries.length,
  };
}
