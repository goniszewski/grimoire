import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Public documentation link check (TASK-141).
 *
 * Verifies that every relative Markdown link in the published documentation
 * resolves to a file or directory in this checkout, and that `#fragment`
 * anchors into Markdown files match a heading. External (http/mailto) links
 * are not fetched: the check stays offline and deterministic.
 */

function repoRoot(): string {
  return resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
}
const ROOT_DOCS = [
  "README.md",
  "API.md",
  "CHANGELOG.md",
  "CONTEXT.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "AGENTS.md",
  "CLAUDE.md",
];

export interface BrokenLink {
  file: string;
  link: string;
  reason: string;
}

export function slugify(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s/g, "-");
}

/** Removes an ATX closing-hash run ("## Title ##") without a backtracking regex. */
function stripClosingHashes(text: string): string {
  const trimmed = text.trimEnd();
  let end = trimmed.length;
  while (end > 0 && trimmed[end - 1] === "#") end--;
  const hasSpaceBefore = end > 0 && end < trimmed.length && /\s/.test(trimmed[end - 1]);
  return hasSpaceBefore ? trimmed.slice(0, end).trimEnd() : trimmed;
}

export function headingSlugs(markdown: string): Set<string> {
  const slugs = new Set<string>();
  const counts = new Map<string, number>();
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const m = /^#{1,6}\s+(\S.*)$/.exec(line);
    if (!m) continue;
    // Drop link targets and a closing-hash run; slugify removes the leftover brackets.
    const base = slugify(stripClosingHashes(m[1].replace(/\]\([^)]*\)/g, "")));
    const n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    slugs.add(n === 0 ? base : `${base}-${n}`);
  }
  return slugs;
}

export function extractLinks(markdown: string): string[] {
  const links: string[] = [];
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const stripped = line.replace(/`[^`]*`/g, "");
    for (const m of stripped.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) links.push(m[1]);
  }
  return links;
}

export function checkFile(file: string, root = repoRoot()): BrokenLink[] {
  const broken: BrokenLink[] = [];
  const markdown = readFileSync(file, "utf8");
  for (const link of extractLinks(markdown)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(link) || link.startsWith("//")) continue;
    const [rawPath, fragment] = link.split("#");
    const target = rawPath ? resolve(dirname(file), decodeURIComponent(rawPath)) : file;
    const rel = relative(root, file);
    if (!existsSync(target)) {
      broken.push({ file: rel, link, reason: "target does not exist" });
      continue;
    }
    if (fragment && target.endsWith(".md") && statSync(target).isFile()) {
      if (!headingSlugs(readFileSync(target, "utf8")).has(fragment.toLowerCase())) {
        broken.push({ file: rel, link, reason: `no heading for #${fragment}` });
      }
    }
  }
  return broken;
}

export function publicDocFiles(root = repoRoot()): string[] {
  const files = ROOT_DOCS.map((f) => join(root, f)).filter(existsSync);
  const docs = join(root, "docs");
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith(".md")) files.push(full);
    }
  };
  if (existsSync(docs)) walk(docs);
  return files;
}

if (import.meta.main) {
  const broken = publicDocFiles().flatMap((f) => checkFile(f));
  if (broken.length > 0) {
    console.error("Broken documentation links:");
    for (const b of broken) console.error(`  ${b.file}: ${b.link} (${b.reason})`);
    process.exit(1);
  }
  console.log(`docs-links: ${publicDocFiles().length} documents, all relative links resolve`);
}
